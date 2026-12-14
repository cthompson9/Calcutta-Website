import { Router } from "express";
import { targetsEngine } from "../lib/engine/agent/legacyTarget";
import {sendParsedJson,ErrorResponse} from "../lib/sendParsedJson";
import healthRouter from "./health";
import teamsRouter from "./teams";
import biddersRouter from "./bidders";
import summaryRouter from "./summary";
import seasonsRouter from "./seasons";
import calcuttasRouter from "./calcuttas";
import resultsRouter from "./results";
import tradesRouter from "./trades";
import mtmRouter from "./mtm";
import auctionImportRouter from "./auctionImport";
import periodsRouter from "./periods";
import nflStandingsImportRouter from "./nflStandingsImport";
import jobsRouter from "./jobs";
import v2AgentRouter from "./v2Agent";
import normalizedHistoricalRouter from "./normalizedHistorical";
import calendarsRouter from "./calendars";
import auctionsRouter from "./auctions";
import listenerRouter from "./listener";
import mlbResultsRouter from "./mlbResults";
import engineRouter from "./agentEngine";

const router = Router();
router.use(engineRouter);
router.use(async(req,res,next)=>{
  if(req.path.startsWith("/listener/sessions/")||req.path==="/listener/tickets")return next();
  const args: Record<string,unknown> = {};
  const pathKeys:Record<string,string>={calcuttas:"calcuttaId",trades:"tradeId",calendars:"calendarId",auctions:"auctionId",entries:"entryId",lots:"lotId"};
  const segments=req.path.split("/");
  for(let i=1;i<segments.length-1;i++){
    const key=pathKeys[segments[i]!.toLowerCase()];
    if(key) args[key]=decodeURIComponent(segments[i+1]!);
  }
  if(await targetsEngine(args) || await targetsEngine(req.query) || await targetsEngine(req.body??{})){
    sendParsedJson(res,ErrorResponse,{error:"Use an authorized competition capability."},403);
    return;
  }
  next();
});

router.use(healthRouter);
router.use(teamsRouter);
router.use(biddersRouter);
router.use(summaryRouter);
router.use(seasonsRouter);
router.use(calcuttasRouter);
router.use(resultsRouter);
router.use(mlbResultsRouter);
router.use(tradesRouter);
router.use(mtmRouter);
router.use(auctionImportRouter);
router.use(periodsRouter);
router.use(nflStandingsImportRouter);
router.use(jobsRouter);
router.use(v2AgentRouter);
router.use(normalizedHistoricalRouter);
router.use(calendarsRouter);
router.use(auctionsRouter);
router.use(listenerRouter);

export default router;
