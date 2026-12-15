import { Router } from "express";
import { getFieldWeather, getWeatherHistory } from "../controllers/weatherController.js";
const router = Router();
router.get("/", getFieldWeather);
router.get("/history", getWeatherHistory);
export default router;
