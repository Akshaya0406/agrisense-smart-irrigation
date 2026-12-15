import { Router } from "express";
import { getAlerts } from "../controllers/alertsController.js";
import {
  getNotificationSettings,
  updateNotificationSettings,
  subscribePush,
  unsubscribePush,
  testNotifications,
  getDeliveryLog
} from "../controllers/notificationController.js";
const router = Router();
router.get("/", getAlerts);
router.get("/notifications", getNotificationSettings);
router.put("/notifications", updateNotificationSettings);
router.post("/notifications/push/subscribe", subscribePush);
router.post("/notifications/push/unsubscribe", unsubscribePush);
router.post("/notifications/test", testNotifications);
router.get("/notifications/push/public-key", (req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY || null, configured: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT) });
});
router.get("/notifications/delivery-log", getDeliveryLog);
export default router;
