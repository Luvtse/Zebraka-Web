import dotenv from "dotenv";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { createServer as createViteServer } from "vite";
import { getAdminDb } from "./server/firebaseAdmin";
import { createApiRouter } from "./server/routes/admin";
import { ChapaPaymentAdapter, resolveChapaConfig } from "./server/zebraka/payments/chapaAdapter";
import { COLLECTIONS } from "./server/zebraka/shared/collections";
import { createRequestId, fail, ok } from "./server/zebraka/shared/envelope";

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";

async function startServer(): Promise<void> {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  // Chapa webhook MUST receive raw body BEFORE express.json() for HMAC-SHA256 verification.
  app.post(
    "/api/webhooks/chapa",
    express.raw({ type: "application/json", limit: "256kb" }),
    async (req, res) => {
      const reqId = createRequestId();
      const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
      const signature =
        req.header("x-chapa-signature") ?? req.header("chapa-signature") ?? undefined;
      const chapaConfig = resolveChapaConfig(process.env);
      const adapter = new ChapaPaymentAdapter(chapaConfig);

      if (!chapaConfig.webhookSecret) {
        res.status(503).json(fail("INVALID_PAYMENT", "Webhook secret is not configured.", reqId));
        return;
      }
      if (!adapter.verifyWebhookSignature(rawBody, signature)) {
        res.status(401).json(fail("INVALID_PAYMENT", "Invalid Chapa webhook signature.", reqId));
        return;
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        res.status(400).json(fail("VALIDATION_ERROR", "Malformed webhook JSON body.", reqId));
        return;
      }

      const txRef = typeof parsed.tx_ref === "string" ? parsed.tx_ref.trim() : "";
      const eventId = txRef
        ? `chapa_${txRef}`
        : `chapa_${Date.now().toString(36)}`;

      try {
        const db = getAdminDb();
        await db.collection(COLLECTIONS.paymentWebhookEvents).doc(eventId).set(
          {
            eventId,
            provider: "chapa",
            txRef,
            eventStatus: typeof parsed.status === "string" ? parsed.status : "unknown",
            receivedAt: new Date().toISOString(),
            verifiedSignature: true,
          },
          { merge: true },
        );

        res.json(ok({ received: true, eventId }, reqId));
      } catch (err) {
        res.status(500).json(
          fail("INTERNAL_ERROR", err instanceof Error ? err.message : "Webhook persistence failed.", reqId),
        );
      }
    },
  );

  // Standard JSON body parsing for all remaining API routes
  app.use(express.json({ limit: "256kb" }));

  // Mount Control Center API
  app.use("/api", createApiRouter());

  // Fallback for unknown /api/* paths
  app.use("/api", (_req, res) => {
    res.status(404).json(fail("RESOURCE_NOT_FOUND", "API endpoint not found."));
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Zebraka Control Center listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start Zebraka Control Center server:", err);
  process.exit(1);
});
