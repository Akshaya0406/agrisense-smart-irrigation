import { Router } from "express";
import { register, login, forgotPassword, resetPassword, me, logout } from "../controllers/authController.js";
import { requireAuth, rateLimit } from "../middleware/auth.js";

const router = Router();
const byIpEmail = (req) => `${req.ip}|${String(req.body?.email || "").toLowerCase()}`;
const loginLimiter = rateLimit({ windowMs: 15 * 60000, max: 10, key: byIpEmail });
const slowLimiter = rateLimit({ windowMs: 15 * 60000, max: 10 });

router.post("/register", slowLimiter, register);
router.post("/login", loginLimiter, login);
router.post("/forgot-password", slowLimiter, forgotPassword);
router.post("/reset-password", slowLimiter, resetPassword);
router.get("/me", requireAuth, me);
router.post("/logout", requireAuth, logout);
export default router;
