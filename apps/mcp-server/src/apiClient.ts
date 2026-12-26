export function getCommerceApiUrl(): string {
  return (process.env.COMMERCE_API_URL || "http://localhost:8000").replace(
    /\/+$/,
    ""
  );
}

export class CommerceApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "CommerceApiError";
  }
}

export async function callCommerceApi<T = unknown>(
  token: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  endpoint: string,
  body?: unknown
): Promise<T> {
  const url = `${getCommerceApiUrl()}/api${endpoint}`;
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  if (!res.ok) {
    const code = typeof data.error === "string" ? data.error : "API_ERROR";
    const message =
      typeof data.message === "string"
        ? data.message
        : `Commerce API returned ${res.status}`;
    throw new CommerceApiError(res.status, code, message);
  }

  return data as T;
}
