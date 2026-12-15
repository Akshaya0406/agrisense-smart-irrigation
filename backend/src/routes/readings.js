import { Router } from "express";
import { listReadings, saveManualReading, getHistoricalReadings, downloadHistoryCsv, downloadHistoryPdf } from "../controllers/readingsController.js";
const router = Router(); // behind requireAuth
router.get("/", listReadings);
router.post("/", saveManualReading);
router.get("/history", getHistoricalReadings);
router.get("/history/csv", downloadHistoryCsv);
router.get("/history/pdf", downloadHistoryPdf);
export default router;
