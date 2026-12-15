import { Router } from "express";
import { requireAdmin } from "../middleware/auth.js";
import * as ml from "../controllers/mlController.js";

const router = Router(); // behind requireAuth
router.get("/model/info", ml.modelInfo);
router.get("/dataset/status", ml.datasetStatus);
router.get("/train/status", ml.trainStatus);
router.get("/dataset/download", ml.downloadDataset);
router.get("/report/download", ml.downloadReport);
router.post("/dataset/prepare", requireAdmin, ml.prepareDataset);
router.post("/train", requireAdmin, ml.startTraining);
router.get("/whoami", (req, res) => res.json({ isAdmin: String(process.env.ADMIN_EMAILS || "").toLowerCase().split(",").map((s) => s.trim()).includes(req.user.email.toLowerCase()) }));
export default router;
