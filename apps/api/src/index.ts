import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express, { type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import { ZodError } from "zod";
import { AppError } from "./lib/errors.js";
import { authRouter, evalRouter } from "./routes/auth.js";
import { chatRouter } from "./routes/chat.js";
import { commerceRouter } from "./routes/commerce.js";

// Load root .env if running from apps/api
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "twiggy-commerce-api" });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/eval", evalRouter);
  app.use("/api/chat", chatRouter);
  app.use("/api", commerceRouter);

  app.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (err instanceof AppError) {
        res.status(err.statusCode).json({
          error: err.code,
          message: err.message,
        });
        return;
      }

      if (err instanceof ZodError) {
        res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Invalid request payload.",
          details: err.flatten(),
        });
        return;
      }

      console.error("Unhandled API error:", err);
      res.status(500).json({
        error: "INTERNAL_ERROR",
        message: "Internal server error.",
      });
    }
  );

  return app;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 8000;
  const app = createApp();
  app.listen(port, () => {
    console.log(`Twiggy Commerce API listening on http://localhost:${port}`);
  });
}
