# Security & data ownership

* Passwords: bcrypt. Tokens: HS256 JWT with `sub`, `iss=agrisense-api`, `aud=agrisense-app`, `exp`, and `tv` (token version).
  The backend re-reads the user on every request: disabled accounts and logged-out tokens (`tv` mismatch) are rejected.
* **Your old tokens stop working after this upgrade** (they lack issuer/audience). Everyone logs in once more.
* Farms/fields/readings/schedules are reachable only through `farms.user_id = <id from the token>`. IDs sent by the browser are never trusted.
* REST devices use `X-Sensor-Key` (shown once at registration, stored only as a SHA-256 hash). Rotate it from Farm Registration → "New device key".
* FastAPI accepts `X-Service-Token` (used by Express) or a valid farmer JWT; training/data actions accept only the service token, and Express
  additionally requires the caller's email to be in `ADMIN_EMAILS`.
* JWT secret and service token live only in `.env` files (never in frontend code). Do not commit them.

## Existing farms with no owner
Migration assigns old farms to an account **only when** the stored `farmer_email` equals a registered user's email.
Others become invisible to everyone (safer than guessing). To assign one yourself (psql / pgAdmin):
```sql
SELECT f.id, f.farm_name, f.farmer_email FROM farms f WHERE f.user_id IS NULL;
UPDATE farms SET user_id = (SELECT id FROM users WHERE LOWER(email) = LOWER('owner@example.com')),
                 farmer_email = 'owner@example.com' WHERE id = '<farm id from the SELECT above>';
```
## Check your stored timestamps (one-time)
The old migration could shift `sensor_readings.recorded_at` by your server's UTC offset. Compare:
```sql
SELECT recorded_at, created_at, recorded_at - created_at AS diff FROM sensor_readings ORDER BY created_at DESC LIMIT 10;
```
For readings entered "now" the difference should be seconds, not hours. If it is hours, tell me the offset and I will provide a correction script.
## Deleting a field
Deleting a field also deletes its readings and schedules (database cascade). The screen asks you to confirm.
