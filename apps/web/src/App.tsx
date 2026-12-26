import { useCallback, useEffect, useState, type FormEvent } from "react";

const API_URL = (import.meta.env.VITE_API_URL || "http://localhost:8000").replace(
  /\/+$/,
  ""
);

interface User {
  id: string;
  email: string;
  name: string;
  city: string;
  diet: string;
  allergens: string[];
  defaultBudget: number | null;
}

interface CartItem {
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}

interface CartState {
  restaurantName: string | null;
  items: CartItem[];
  total: number;
  exceedsHighValueThreshold: boolean;
}

interface OrderState {
  orderId: string;
  status: string;
  restaurantName: string;
  total: number;
  etaMinutes: number;
  items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number }>;
}

interface ToolTrace {
  tool: string;
  args: Record<string, unknown>;
  isError?: boolean;
  durationMs?: number;
  status: "running" | "done";
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  traces?: ToolTrace[];
}

export default function App() {
  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem("twiggy_token")
  );
  const [user, setUser] = useState<User | null>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [authError, setAuthError] = useState<string | null>(null);

  // Auth form fields
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState("veg");
  const [allergensInput, setAllergensInput] = useState("");
  const [budget, setBudget] = useState("500");

  // Chat & Commerce state
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      text: "Hi! I'm Genie, your Twiggy AI food assistant. Tell me what you're craving, your budget, or any preferences.",
    },
  ]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceOutput, setVoiceOutput] = useState(false);
  const [cart, setCart] = useState<CartState | null>(null);
  const [orders, setOrders] = useState<OrderState[]>([]);

  const fetchWithAuth = useCallback(
    async (path: string, init?: RequestInit) => {
      const res = await fetch(`${API_URL}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init?.headers ?? {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || `Request failed (${res.status})`);
      }
      return data;
    },
    [token]
  );

  const refreshCartAndOrders = useCallback(async () => {
    if (!token) return;
    try {
      const [cartData, ordersData] = await Promise.all([
        fetchWithAuth("/api/cart"),
        fetchWithAuth("/api/orders"),
      ]);
      setCart(cartData.cart);
      setOrders(ordersData.orders);
    } catch {
      // Ignore transient refresh errors
    }
  }, [token, fetchWithAuth]);

  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    fetchWithAuth("/api/auth/me")
      .then((data) => {
        setUser(data.user);
        return refreshCartAndOrders();
      })
      .catch(() => {
        localStorage.removeItem("twiggy_token");
        setToken(null);
        setUser(null);
      });
  }, [token, fetchWithAuth, refreshCartAndOrders]);

  // G3: Push live order updates into chat via SSE
  useEffect(() => {
    if (!token) return;
    const es = new EventSource(
      `${API_URL}/api/orders/stream?token=${encodeURIComponent(token)}`
    );
    es.addEventListener("order_status", (evt) => {
      try {
        const data = JSON.parse((evt as MessageEvent).data) as {
          orderId: string;
          status: string;
          restaurantName: string;
        };
        setMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "assistant",
            text: `Order update (${data.restaurantName}): ${data.status}`,
          },
        ]);
        refreshCartAndOrders();
      } catch {
        // ignore malformed SSE payload
      }
    });
    return () => es.close();
  }, [token, refreshCartAndOrders]);

  function handleVoiceInput() {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRec) {
      alert("Speech recognition is not supported in this browser.");
      return;
    }

    const recognition = new SpeechRec() as {
      lang: string;
      interimResults: boolean;
      onstart: () => void;
      onend: () => void;
      onerror: () => void;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      start: () => void;
    };
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.onstart = () => setListening(true);
    recognition.onend = () => setListening(false);
    recognition.onerror = () => setListening(false);
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    recognition.start();
  }

  async function handleAuthSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const payload =
        mode === "login"
          ? { email, password }
          : {
              email,
              password,
              name: name || "Twiggy User",
              city,
              diet,
              allergens: allergensInput
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
              defaultBudget: budget ? Number(budget) : undefined,
            };

      const res = await fetch(`${API_URL}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || "Authentication failed");
      }
      localStorage.setItem("twiggy_token", data.token);
      setToken(data.token);
      setUser(data.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Auth failed");
    }
  }

  async function handleSend(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending || !token) return;

    const userMsgId = crypto.randomUUID();
    const assistantMsgId = crypto.randomUUID();

    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", text: trimmed },
      { id: assistantMsgId, role: "assistant", text: "Thinking...", traces: [] },
    ]);
    setInput("");
    setSending(true);

    try {
      const res = await fetch(`${API_URL}/api/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: trimmed, sessionId: "web" }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || `Chat failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";

        for (const raw of events) {
          const lines = raw.split("\n");
          const eventLine = lines.find((l) => l.startsWith("event: "));
          const dataLine = lines.find((l) => l.startsWith("data: "));
          if (!eventLine || !dataLine) continue;

          const eventName = eventLine.slice(7).trim();
          const data = JSON.parse(dataLine.slice(6));

          if (eventName === "tool_call") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? {
                      ...m,
                      traces: [
                        ...(m.traces ?? []),
                        { tool: data.tool, args: data.args, status: "running" },
                      ],
                    }
                  : m
              )
            );
          } else if (eventName === "tool_result") {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantMsgId) return m;
                const traces = [...(m.traces ?? [])];
                const idx = traces.findIndex(
                  (t) => t.tool === data.tool && t.status === "running"
                );
                if (idx !== -1) {
                  traces[idx] = {
                    ...traces[idx],
                    status: "done",
                    isError: data.isError,
                    durationMs: data.durationMs,
                  };
                }
                return { ...m, traces };
              })
            );
            refreshCartAndOrders();
          } else if (eventName === "reply") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId ? { ...m, text: data.reply } : m
              )
            );
            if (voiceOutput && "speechSynthesis" in window) {
              window.speechSynthesis.cancel();
              window.speechSynthesis.speak(new SpeechSynthesisUtterance(data.reply));
            }
          } else if (eventName === "error") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantMsgId
                  ? { ...m, text: `Error: ${data.message}` }
                  : m
              )
            );
          }
        }
      }
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                text: `Error: ${err instanceof Error ? err.message : "Failed to reach Genie"}`,
              }
            : m
        )
      );
    } finally {
      setSending(false);
      refreshCartAndOrders();
    }
  }

  async function handleCancelOrder(orderId: string) {
    try {
      await fetchWithAuth(`/api/orders/${orderId}/cancel`, { method: "POST" });
      refreshCartAndOrders();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Cannot cancel order");
    }
  }

  function handleLogout() {
    localStorage.removeItem("twiggy_token");
    setToken(null);
    setUser(null);
  }

  if (!token || !user) {
    return (
      <div className="auth-container">
        <form className="auth-card" onSubmit={handleAuthSubmit}>
          <h1>Twiggy Genie</h1>
          <p>
            {mode === "login"
              ? "Sign in to order with the Genie AI agent"
              : "Create an account with your dietary preferences"}
          </p>

          {authError && <div className="error-banner">{authError}</div>}

          <div className="field">
            <label>Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div className="field">
            <label>Password</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••"
            />
          </div>

          {mode === "signup" && (
            <>
              <div className="field">
                <label>Name</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                />
              </div>
              <div className="row-2">
                <div className="field">
                  <label>City</label>
                  <select value={city} onChange={(e) => setCity(e.target.value)}>
                    <option>Bengaluru</option>
                    <option>Mumbai</option>
                    <option>Delhi</option>
                    <option>Hyderabad</option>
                    <option>Chennai</option>
                    <option>Pune</option>
                  </select>
                </div>
                <div className="field">
                  <label>Diet</label>
                  <select value={diet} onChange={(e) => setDiet(e.target.value)}>
                    <option value="veg">veg</option>
                    <option value="jain">jain</option>
                    <option value="eggetarian">eggetarian</option>
                    <option value="nonveg">nonveg</option>
                  </select>
                </div>
              </div>
              <div className="row-2">
                <div className="field">
                  <label>Allergens (comma-separated)</label>
                  <input
                    value={allergensInput}
                    onChange={(e) => setAllergensInput(e.target.value)}
                    placeholder="peanut, shellfish"
                  />
                </div>
                <div className="field">
                  <label>Default Budget (₹)</label>
                  <input
                    type="number"
                    value={budget}
                    onChange={(e) => setBudget(e.target.value)}
                  />
                </div>
              </div>
            </>
          )}

          <button className="btn" style={{ width: "100%" }} type="submit">
            {mode === "login" ? "Sign In" : "Create Account"}
          </button>

          <p style={{ marginTop: 14, textAlign: "center" }}>
            {mode === "login" ? "New to Twiggy? " : "Already have an account? "}
            <button
              type="button"
              onClick={() => setMode(mode === "login" ? "signup" : "login")}
              style={{
                background: "none",
                border: "none",
                color: "var(--accent)",
                cursor: "pointer",
                padding: 0,
              }}
            >
              {mode === "login" ? "Sign up" : "Sign in"}
            </button>
          </p>
        </form>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>Twiggy Genie</span>
          <span className="badge">{user.city}</span>
          <span className="badge">{user.diet}</span>
          {user.allergens.length > 0 && (
            <span className="badge">No {user.allergens.join(", ")}</span>
          )}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            className="btn btn-secondary"
            onClick={async () => {
              await fetchWithAuth("/api/chat/web", { method: "DELETE" });
              setMessages([
                {
                  id: "welcome",
                  role: "assistant",
                  text: "Started a fresh chat. What would you like to order?",
                },
              ]);
            }}
          >
            New Chat
          </button>
          <button className="btn btn-secondary" onClick={handleLogout}>
            Logout
          </button>
        </div>
      </header>

      <div className="main-grid">
        <section className="chat-pane">
          <div className="messages">
            {messages.map((m) => (
              <div key={m.id} className={`msg ${m.role}`}>
                <div>{m.text}</div>
                {m.traces && m.traces.length > 0 && (
                  <div className="tool-trace">
                    {m.traces.map((t, idx) => (
                      <div
                        key={idx}
                        className={`tool-chip ${
                          t.status === "running"
                            ? ""
                            : t.isError
                              ? "error"
                              : "ok"
                        }`}
                      >
                        <strong>{t.tool}</strong>({JSON.stringify(t.args)}){" "}
                        {t.status === "running"
                          ? "⏳"
                          : t.isError
                            ? `✗ (${t.durationMs}ms)`
                            : `✓ (${t.durationMs}ms)`}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          <form className="chat-input-bar" onSubmit={handleSend}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleVoiceInput}
              disabled={sending}
              title="Voice input"
            >
              {listening ? "Listening..." : "🎤"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setVoiceOutput((v) => !v)}
              title="Toggle voice replies"
            >
              {voiceOutput ? "🔊" : "🔇"}
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder='Try: "Order something spicy under 300 that arrives in 30 minutes"'
              disabled={sending}
            />
            <button className="btn" type="submit" disabled={sending || !input.trim()}>
              {sending ? "Sending..." : "Send"}
            </button>
          </form>
        </section>

        <aside className="sidebar">
          <div className="panel">
            <h2>
              <span>Live Cart</span>
              {cart && cart.items.length > 0 && (
                <span className="badge">₹{cart.total}</span>
              )}
            </h2>
            {!cart || cart.items.length === 0 ? (
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                Your cart is empty.
              </p>
            ) : (
              <>
                <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
                  {cart.restaurantName}
                </div>
                {cart.items.map((item) => (
                  <div key={item.dishId} className="cart-item">
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <span>
                        {item.quantity} × {item.name}
                      </span>
                      <strong>₹{item.lineTotal}</strong>
                    </div>
                  </div>
                ))}
                {cart.exceedsHighValueThreshold && (
                  <div
                    style={{
                      marginTop: 10,
                      fontSize: 12,
                      color: "var(--warning)",
                    }}
                  >
                    High-value order (&gt; ₹2,000): extra confirmation required.
                  </div>
                )}
              </>
            )}
          </div>

          <div className="panel">
            <h2>Orders</h2>
            {orders.length === 0 ? (
              <p style={{ color: "var(--muted)", fontSize: 13, margin: 0 }}>
                No orders placed yet.
              </p>
            ) : (
              orders.map((o) => (
                <div key={o.orderId} className="order-card">
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <strong>{o.restaurantName}</strong>
                    <span className="badge">{o.status}</span>
                  </div>
                  <div style={{ color: "var(--muted)", marginTop: 4 }}>
                    ₹{o.total} · ETA {o.etaMinutes} min
                  </div>
                  {(o.status === "PLACED" || o.status === "ACCEPTED") && (
                    <button
                      className="btn btn-danger"
                      style={{ marginTop: 8, padding: "5px 10px", fontSize: 12 }}
                      onClick={() => handleCancelOrder(o.orderId)}
                    >
                      Cancel Order
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
