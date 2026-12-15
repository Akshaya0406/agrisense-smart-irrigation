import { Router } from "express";
import { listFarms, registerFarm, updateField, deleteField, updateProfile, getOptions, rotateSensorKey, geocodeSearch, reverseGeocode } from "../controllers/farmsController.js";

const router = Router(); // mounted behind requireAuth in server.js
router.get("/options", getOptions);
router.get("/geocode", geocodeSearch);
router.get("/reverse", reverseGeocode);
router.get("/", listFarms);
router.post("/", registerFarm);
router.put("/profile", updateProfile);
router.put("/fields/:id", updateField);
router.post("/fields/:id/sensor-key", rotateSensorKey);
router.delete("/:id", deleteField);
export default router;
