import { Router } from "express";
import {
  capabilityInputs,
  outputSchema,
  buildAgentOpenApi,
  agentError,
  type CapabilityName,
} from "@workspace/api-zod";
import { z } from "zod/v4";
import {
  authenticate,
  engineEnabled,
  safeError,
} from "../lib/engine/agent/auth";
import { dispatch } from "../lib/engine/agent/capabilities";
import { sendParsedJson } from "../lib/sendParsedJson";
const router = Router();
router.post("/agent/capabilities/:name", async (req, res): Promise<void> => {
  if (!engineEnabled() || !Object.hasOwn(capabilityInputs, req.params.name)) {
    sendParsedJson(
      res,
      agentError,
      {
        code: "UNKNOWN_CAPABILITY",
        retryable: false,
        recovery: "Discover available capabilities.",
      },
      404,
    );
    return;
  }
  try {
    const principal = await authenticate(
      req.get("Authorization")?.replace(/^Bearer /, ""),
    );
    if (!principal) {
      sendParsedJson(
        res,
        agentError,
        {
          code: "FORBIDDEN",
          retryable: false,
          recovery: "Authenticate for this pool.",
        },
        403,
      );
      return;
    }
    res.set("Cache-Control", "private, no-store");
    const name = req.params.name as CapabilityName;
    sendParsedJson(
      res,
      outputSchema(name),
      await dispatch(principal, name, req.body),
    );
  } catch (e) {
    const failure = safeError(e);
    sendParsedJson(res, agentError, failure.error, failure.status);
  }
});
router.get("/agent/openapi.json", (_req, res): void => {
  if (!engineEnabled()) {
    res.sendStatus(404);
    return;
  }
  const spec = buildAgentOpenApi();
  sendParsedJson(
    res,
    z.object({
      openapi: z.string(),
      info: z.object({ title: z.string(), version: z.string() }),
      servers: z.array(z.object({ url: z.string() })),
      paths: z.record(z.string(), z.unknown()),
    }),
    spec,
  );
});
export default router;
