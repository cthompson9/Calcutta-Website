import { Router } from "express";
import { capabilityInputs,agentEnvelope,agentError } from "@workspace/api-zod";
import { z } from "zod/v4";
import { authenticate,engineEnabled,safeError } from "../lib/engine/agent/auth";
import { dispatch } from "../lib/engine/agent/capabilities";
import { sendParsedJson } from "../lib/sendParsedJson";
const router=Router();
router.post("/agent/capabilities/:name",async(req,res):Promise<void>=>{
  if(!engineEnabled()||!Object.hasOwn(capabilityInputs,req.params.name)){sendParsedJson(res,agentError,{code:"UNKNOWN_CAPABILITY",retryable:false,recovery:"Discover available capabilities."},404);return;}
  try{
    const principal=await authenticate(req.get("Authorization")?.replace(/^Bearer /,""));
    if(!principal){sendParsedJson(res,agentError,{code:"FORBIDDEN",retryable:false,recovery:"Authenticate for this pool."},403);return;}
    res.set("Cache-Control","private, no-store");
    sendParsedJson(res,agentEnvelope,await dispatch(principal,req.params.name as keyof typeof capabilityInputs,req.body));
  }catch(e){const failure=safeError(e);sendParsedJson(res,agentError,failure.error,failure.status);}
});
router.get("/agent/openapi.json",(_req,res):void=>{
  if(!engineEnabled()){res.sendStatus(404);return;}
  const paths=Object.fromEntries(Object.entries(capabilityInputs).map(([name,schema])=>["/agent/capabilities/"+name,{post:{operationId:name,
    requestBody:{required:true,content:{"application/json":{schema:z.toJSONSchema(schema)}}},
    responses:{"200":{description:"Scoped result",content:{"application/json":{schema:z.toJSONSchema(agentEnvelope)}}},"default":{description:"Capability error",content:{"application/json":{schema:z.toJSONSchema(agentError)}}}}}}]));
  sendParsedJson(res,z.object({openapi:z.string(),info:z.object({title:z.string(),version:z.string()}),servers:z.array(z.object({url:z.string()})),paths:z.record(z.string(),z.unknown())}),
    {openapi:"3.1.0",info:{title:"Calcutta capabilities",version:"1"},servers:[{url:"/api"}],paths});
});
export default router;
