const fs = require("fs");
const { Client } = require("pg");

const env = fs.readFileSync(".env", "utf8");

const line = env
  .split(/\r?\n/)
  .find((item) => item.startsWith("DIRECT_URL="));

if (!line) {
  console.log("DIRECT_URL not found");
  process.exit(1);
}

const url = line
  .slice("DIRECT_URL=".length)
  .trim()
  .replace(/^["']|["']$/g, "")
  .replace(/([?&])sslmode=[^&]*/i, "$1")
  .replace(/[?&]$/, "");

const client = new Client({
  connectionString: url,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 10000,
});

async function testConnection() {
  try {
    await client.connect();
    const result = await client.query("SELECT NOW()");
    console.log("SUCCESS: PostgreSQL connected!");
    console.log(result.rows[0]);
  } catch (error) {
    console.log("FAILED:", error.message);
    console.log("ERROR CODE:", error.code);
  } finally {
    await client.end().catch(() => {});
  }
}

testConnection();