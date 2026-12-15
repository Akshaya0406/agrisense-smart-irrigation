import { Router } from "express";
import {
  startScheduledPumpSimulation,
  virtualReading,
  virtualPumpStatus,
  startVirtualPump,
  stopVirtualPump,
  virtualPumpHistory
} from "../controllers/virtualIoTController.js";

const router = Router();

router.post("/reading", virtualReading);
router.get("/pump/status", virtualPumpStatus);
router.post("/pump/start", startVirtualPump);
router.post("/pump/start-scheduled", startScheduledPumpSimulation);
router.post("/pump/stop", stopVirtualPump);
router.get("/pump/history", virtualPumpHistory);

export default router;

