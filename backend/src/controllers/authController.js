import pool from "../services/db.js";
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { signToken } from "../middleware/auth.js";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const mobilePattern = /^\+?[0-9][0-9\s-]{7,14}$/;
const passwordProblem = (pw) =>
  pw.length < 8 ? "Password must contain at least 8 characters."
  : pw.length > 128 ? "Password is too long."
  : !/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw) ? "Password must contain at least one letter and one number." : null;
const hashToken = (token) => createHash("sha256").update(token).digest("hex");

export async function register(req, res) {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const mobile = typeof req.body?.mobile === "string" ? req.body.mobile.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const preferredLanguage = ["en", "hi", "kn"].includes(req.body?.preferredLanguage)
      ? req.body.preferredLanguage : "en";

    if (!name || !email || !password) {
      return res.status(400).json({ error: "Name, email and password are required." });
    }
    if (!emailPattern.test(email)) {
      return res.status(400).json({ error: "Enter a valid email address." });
    }
    if (passwordProblem(password)) {
      return res.status(400).json({ error: passwordProblem(password) });
    }
    if (mobile && !mobilePattern.test(mobile)) {
      return res.status(400).json({ error: "Enter a valid mobile number (digits, optional + and spaces)." });
    }
    if (name.length > 120) return res.status(400).json({ error: "Name is too long." });

    const existing = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    if (existing.rowCount) {
      return res.status(409).json({ error: "This email is already registered. Please log in instead." });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await pool.query(
      `INSERT INTO users (name, email, mobile, password_hash, preferred_language)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, email, mobile, preferred_language`,
      [name, email, mobile || null, passwordHash, preferredLanguage]
    );

    return res.status(201).json({ message: "Registration successful. Please log in.", user: result.rows[0] });
  } catch (error) {
    console.error("Registration database error:", error);
    if (error?.code === "23505") {
      return res.status(409).json({ error: "This email is already registered. Please log in instead." });
    }
    if (error?.code === "42P01" || error?.code === "42703") {
      return res.status(503).json({ error: "The user database table is not ready. Restart the backend and check its migration output." });
    }
    return res.status(500).json({ error: "Registration failed because the database could not save the account. Check the backend terminal." });
  }
}

export async function login(req, res) {
  try {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!email || !password) return res.status(400).json({ error: "Email and password are required." });

    const result = await pool.query(
      `SELECT id, name, email, mobile, preferred_language, password_hash, is_active, token_version
       FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]
    );
    if (!result.rowCount) return res.status(401).json({ error: "Invalid email or password." });

    const user = result.rows[0];
    const validPassword = user.password_hash
      ? await bcrypt.compare(password, user.password_hash)
      : false;
    if (!validPassword) return res.status(401).json({ error: "Invalid email or password." });

    if (user.is_active === false) return res.status(403).json({ error: "This account has been disabled." });

    const token = signToken(user, { remember: req.body?.remember === true });
    return res.json({
      message: "Login successful.", token,
      user: { id: user.id, name: user.name, email: user.email, mobile: user.mobile, preferredLanguage: user.preferred_language || "en" }
    });
  } catch (error) {
    console.error("Login database error:", error);
    return res.status(500).json({ error: "Unable to log in. Check the backend terminal for the database error." });
  }
}

export async function forgotPassword(req, res) {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!emailPattern.test(email)) return res.status(400).json({ error: "Enter a valid email address." });
  try {
    const found = await pool.query("SELECT id, name FROM users WHERE LOWER(email) = $1 LIMIT 1", [email]);
    // Avoid disclosing whether an account exists.
    if (!found.rowCount) return res.json({ message: "If that email is registered, password-reset instructions will be sent." });

    const emailConfigured = Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
    if (!emailConfigured && process.env.NODE_ENV === "production") {
      console.error("Password reset email is not configured: RESEND_API_KEY and EMAIL_FROM are required.");
      return res.status(503).json({ error: "Password reset email delivery is not configured on this server yet." });
    }

    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);
    await pool.query("UPDATE password_reset_tokens SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL", [found.rows[0].id]);
    await pool.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, NOW() + INTERVAL '30 minutes')`, [found.rows[0].id, tokenHash]
    );
    const baseUrl = (process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/$/, "");
    const resetUrl = `${baseUrl}/reset-password?token=${rawToken}`;
    if (!emailConfigured) {
      // Local development only: the link is printed in the BACKEND terminal, never returned to the browser.
      console.log(`[DEV] Password reset link for ${email}: ${resetUrl}`);
      return res.json({ message: "Email delivery is not configured. For local testing, the reset link was printed in the backend terminal." });
    }
    const mailResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [email],
        subject: "Reset your AgriSense password",
        html: `<p>Hello ${String(found.rows[0].name || "Farmer").replace(/[&<>\"']/g, "")} ,</p><p>Use the link below to reset your AgriSense password. It expires in 30 minutes.</p><p><a href="${resetUrl}">Reset password</a></p><p>If you did not request this, ignore this email.</p>`
      })
    });
    if (!mailResponse.ok) {
      const detail = await mailResponse.text();
      console.error("Password reset email provider error:", detail);
      return res.status(502).json({ error: "The password-reset email could not be sent. Check the email provider configuration." });
    }
    return res.json({ message: "Password-reset instructions have been sent if the email is registered." });
  } catch (error) {
    console.error("Forgot-password error:", error);
    return res.status(500).json({ error: "Unable to start password reset. Check the backend terminal." });
  }
}

export async function resetPassword(req, res) {
  const token = typeof req.body?.token === "string" ? req.body.token : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!token || token.length < 32) return res.status(400).json({ error: "This password-reset link is invalid." });
  if (passwordProblem(password)) return res.status(400).json({ error: passwordProblem(password) });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, user_id FROM password_reset_tokens
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
       FOR UPDATE`, [hashToken(token)]
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "This password-reset link has expired or was already used. Request a new one." });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    await client.query("UPDATE users SET password_hash = $1, token_version = token_version + 1 WHERE id = $2", [passwordHash, result.rows[0].user_id]);
    await client.query("UPDATE password_reset_tokens SET used_at = NOW() WHERE id = $1", [result.rows[0].id]);
    await client.query("COMMIT");
    return res.json({ message: "Password updated successfully. Please log in with your new password." });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Reset-password error:", error);
    return res.status(500).json({ error: "Unable to update the password. Please try again." });
  } finally {
    client.release();
  }
}

export async function me(req, res) {
  return res.json({ user: req.user });
}

/** Revokes every token issued so far for this account (token_version bump). */
export async function logout(req, res) {
  try {
    await pool.query("UPDATE users SET token_version = token_version + 1 WHERE id = $1", [req.user.id]);
    return res.json({ message: "Logged out." });
  } catch (error) {
    console.error("Logout error:", error.message);
    return res.status(500).json({ error: "Could not log out cleanly. Your token will still expire automatically." });
  }
}
