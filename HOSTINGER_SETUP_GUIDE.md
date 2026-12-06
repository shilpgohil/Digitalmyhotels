# DigitalMyHotels — Hostinger VPS Production Deployment & DevOps Guide

**Target Stack:** Monorepo (`backend/` + `frontend/`) on Ubuntu 22.04 / 24.04 VPS (Hostinger KVM / CloudPanel)  
**Topology:** `Nginx (HTTPS :443)` → `Next.js 15 (:4000)` → `FastAPI (:4050)` → `PostgreSQL 16 (:5432)`

> **Read Section 1 first** if an existing Hostinger deployment is failing backend communication / login handshake. Over 90% of Hostinger handshake failures come from either **`API_PROXY_TARGET` not being set at BOTH Next.js build-time and runtime**, setting `NEXT_PUBLIC_API_URL` cross-origin, or missing `libgl1` causing FastAPI to crash on `import cv2`.

---

## 1. Architecture & Why Backend Handshake Breaks

Unlike a static SPA talking directly to a separate API domain, DigitalMyHotels uses a **same-origin Backend-for-Frontend (BFF) proxy** inside Next.js so `HttpOnly` refresh cookies (`dmh_refresh`), CORS, and SSE streaming work seamlessly across desktop and mobile browsers:

```text
Browser (https://app.digitalmyhotels.com)
   │  All requests go SAME-ORIGIN to /api/v1/* (NEXT_PUBLIC_API_URL MUST stay empty)
   ▼
Nginx (:443 TLS) ──► proxy_pass http://127.0.0.1:4000 (Next.js)
   │                   Sets Host, X-Forwarded-Proto $scheme, X-Forwarded-For, client_max_body_size 25M
   ▼
Next.js 15 App Server (127.0.0.1:4000 — built & started inside frontend/)
   ├─ POST /api/v1/auth/login      ──► Next.js Route Handler (reads runtime API_PROXY_TARGET)
   ├─ POST /api/v1/auth/refresh    ──► Next.js Route Handler (reads runtime API_PROXY_TARGET; forwards Cookie + X-Refresh-Token + body)
   ├─ POST /api/v1/auth/logout     ──► Next.js Route Handler (reads runtime API_PROXY_TARGET)
   ├─ POST /api/v1/assistant/stream──► Next.js SSE Route Handler (reads runtime API_PROXY_TARGET, unbuffered)
   └─ All other /api/:path*, /health ─► next.config.ts rewrites() (BAKED AT `npm run build` TIME from API_PROXY_TARGET!)
   │
   ▼
FastAPI / Uvicorn (127.0.0.1:4050 — single worker `--workers 1`, started inside backend/)
   │
   ▼
PostgreSQL 16 (127.0.0.1:5432) + Disk Storage (/var/lib/digitalmyhotels/uploads) or Backblaze B2
```

### Critical Handshake Rules (Do Not Skip)

| Rule | Why It Matters |
|---|---|
| **`API_PROXY_TARGET=http://127.0.0.1:4050` MUST exist during BOTH `npm run build` AND runtime** | `frontend/next.config.ts` defaults to `http://127.0.0.1:8001` (local dev port). `rewrites()` bakes `API_PROXY_TARGET` into `.next/routes-manifest.json` at **build time** (serving `/api/v1/auth/me`, bookings, rooms, `/health`), while `src/app/api/v1/auth/*.ts` and `assistant/stream/route.ts` read `process.env.API_PROXY_TARGET` at **runtime**. If missing in either place, Next tries port `8001` instead of `4050`. |
| **`NEXT_PUBLIC_API_URL` MUST remain empty (`""`)** | Setting `NEXT_PUBLIC_API_URL=https://admin.digitalmyhotels.com` forces the browser cross-origin, breaking `dmh_refresh` first-party cookie re-issuance in `/api/v1/auth/login` and `/refresh`. |
| **Build & start inside the exact subdirectories** | Repo root is a monorepo. Backend commands run in `<repo>/backend`; frontend commands run in `<repo>/frontend`. |
| **HTTPS + `X-Forwarded-Proto $scheme` in Nginx** | In `NODE_ENV=production`, Next sets `dmh_refresh` cookie with `Secure=true`. Over plain `http://` IP URLs, browsers drop `Secure` cookies (dual-channel `X-Refresh-Token` fallback now keeps sessions working, but HTTPS is mandatory for production cookies). |
| **Always run FastAPI with `--workers 1`** | Rate limiting (`app/core/rate_limit.py`) is in-memory per process, and `app/main.py` launches 4 background sweep loops in FastAPI `lifespan`. Multiple workers duplicate sweeps and split login rate counters. |

---

## 2. Server Prerequisites (Ubuntu 22.04 / 24.04)

```bash
sudo apt update && sudo apt upgrade -y

# 1. Python 3.12 (required by backend/pyproject.toml >=3.12) + build tools
sudo apt install -y python3.12 python3.12-venv python3.12-dev build-essential

# 2. REQUIRED OpenCV shared libraries for ID / Aadhaar / QR scanner (app/services/id_scanner.py)
# Without libgl1 and libglib2.0-0, `import cv2` crashes FastAPI on boot with libGL.so.1 error!
sudo apt install -y libgl1 libglib2.0-0

# 3. Node.js 24 LTS (matches CI workflow) or Node >= 20 + PM2
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm install -g pm2

# 4. PostgreSQL 16, Nginx, Certbot
sudo apt install -y postgresql postgresql-contrib nginx certbot python3-certbot-nginx curl openssl git
```

Verify installed runtimes:

```bash
python3.12 --version   # Must be 3.12.x
node -v                # Node 20.x or 24.x
psql --version         # PostgreSQL 16.x
```

---

## 3. Clone Repository & Persistent Storage Directory

Keep uploaded guest IDs, selfies, receipts, and hotel logos **outside** the git repository directory so clean rebuilds or re-clones never risk deleting tenant files:

```bash
sudo mkdir -p /var/www/digitalmyhotels /var/lib/digitalmyhotels/uploads
sudo chown -R $USER:$USER /var/www/digitalmyhotels /var/lib/digitalmyhotels

git clone https://github.com/YOUR_ORG/YOUR_REPO.git /var/www/digitalmyhotels
```

> **Note for CloudPanel users:** If your site lives at `/home/digitalmyhotels-app/htdocs/app.digitalmyhotels.com`, adjust `/var/www/digitalmyhotels` to that path in all `WorkingDirectory`, `cwd`, `.venv`, and Nginx `root` lines below. Always `cd .../backend` for Python and `cd .../frontend` for Next.js.

---

## 4. PostgreSQL 16 Database Setup

```bash
sudo -u postgres psql <<'SQL'
CREATE USER dmh_user WITH PASSWORD 'REPLACE_WITH_STRONG_DB_PASSWORD';
CREATE DATABASE digitalmyhotels_prod OWNER dmh_user;
GRANT ALL PRIVILEGES ON DATABASE digitalmyhotels_prod TO dmh_user;
\c digitalmyhotels_prod
GRANT ALL ON SCHEMA public TO dmh_user;
SQL
```

Verify local DB connection:

```bash
PGPASSWORD='REPLACE_WITH_STRONG_DB_PASSWORD' psql -h 127.0.0.1 -p 5432 -U dmh_user -d digitalmyhotels_prod -c "SELECT 1;"
```

*(Note: Local Docker dev uses port `5434`; VPS native PostgreSQL runs on standard port `5432`.)*

---

## 5. Backend Setup (`FastAPI` on `127.0.0.1:4050`)

### 5.1 Virtual Environment & Dependencies

```bash
cd /var/www/digitalmyhotels/backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt
```

Quick sanity check that native libraries load cleanly before configuring `.env`:

```bash
python -c "import cv2, zxingcpp, asyncpg, fastapi; print('All native deps OK')"
```

### 5.2 Generate Cryptographic Keys

Run once and save securely (back them up in a password manager):

```bash
# JWT signing secret (rotate only if intentionally forcing all users to re-login)
openssl rand -hex 32

# Fernet key for guest IDs & hotel UPI IDs at rest
python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

> **CRITICAL:** Never change `UPI_ENCRYPTION_KEY` after live hotels onboard without placing the old key in `UPI_ENCRYPTION_KEY_PREVIOUS`. Changing it without key rotation makes stored hotel UPI IDs and guest full IDs unreadable.

### 5.3 Create `/var/www/digitalmyhotels/backend/.env`

Every variable below matches `backend/app/core/config.py`:

```ini
# ── Application ────────────────────────────────────────────────────────────────
APP_NAME=DigitalMyHotels
APP_ENV=production
DEBUG=false
DOCS_ENABLED=false
API_V1_PREFIX=/api/v1

# ── Database (PostgreSQL 16 on VPS localhost:5432) ─────────────────────────────
DATABASE_URL=postgresql+asyncpg://dmh_user:REPLACE_WITH_STRONG_DB_PASSWORD@127.0.0.1:5432/digitalmyhotels_prod
SQL_ECHO=false

# ── Auth & JWT / Refresh Tokens ────────────────────────────────────────────────
SECRET_KEY=REPLACE_WITH_OPENSSL_RAND_HEX_32
ACCESS_TOKEN_EXPIRE_MINUTES=525600
REFRESH_TOKEN_EXPIRE_DAYS=365
REFRESH_COOKIE_NAME=dmh_refresh
REFRESH_COOKIE_PATH=/api/v1/auth
REFRESH_COOKIE_DOMAIN=
REFRESH_ROTATION_GRACE_SECONDS=2592000

# ── Field Encryption (Fernet) ──────────────────────────────────────────────────
UPI_ENCRYPTION_KEY=REPLACE_WITH_REAL_FERNET_KEY
UPI_ENCRYPTION_KEY_PREVIOUS=

# ── CORS ───────────────────────────────────────────────────────────────────────
CORS_ORIGINS=["https://app.digitalmyhotels.com","https://admin.digitalmyhotels.com"]

# ── Rate Limiting (in-memory, requires --workers 1) ────────────────────────────
RATE_LIMIT_LOGIN_PER_MINUTE=10
RATE_LIMIT_ASSISTANT_PER_MINUTE=30

# ── File Storage ───────────────────────────────────────────────────────────────
# Option A: Persistent VPS disk (recommended when single-VPS Hostinger setup)
STORAGE_BACKEND=local
LOCAL_STORAGE_PATH=/var/lib/digitalmyhotels/uploads

# Option B: Backblaze B2 (uncomment & switch STORAGE_BACKEND=b2 if using external object storage)
# STORAGE_BACKEND=b2
# B2_KEY_ID=
# B2_APPLICATION_KEY=
# B2_BUCKET_NAME=Digitialmyhotels
# B2_ENDPOINT=https://s3.us-east-005.backblazeb2.com
# B2_REGION=us-east-005
# B2_PUBLIC_BASE_URL=

# Option C: Cloudflare R2 (uncomment & switch STORAGE_BACKEND=r2 if migrating to R2)
# R2_ACCOUNT_ID=
# R2_ACCESS_KEY_ID=
# R2_SECRET_ACCESS_KEY=
# R2_BUCKET_NAME=digitalmyhotels-uploads
# R2_PUBLIC_BASE_URL=

# ── Email (Password Reset & Invoices) ──────────────────────────────────────────
# Use "resend" in production with RESEND_API_KEY; use "stub" only while testing without email
EMAIL_BACKEND=resend
EMAIL_FROM=noreply@digitalmyhotels.com
RESEND_API_KEY=REPLACE_WITH_RESEND_API_KEY

# ── Platform UPI Defaults (also configurable in Super Admin UI) ────────────────
PLATFORM_UPI_ID=
PLATFORM_UPI_PAYEE_NAME=DigitalMyHotels
PLATFORM_LOGO_URL=

# ── DMH Intelligence AI Concierge (Owner Read-Only Assistant via Groq) ─────────
# Required ONLY if hotel owners use DMH Intelligence chat (/api/v1/assistant/stream)
GROQ_API_KEY=REPLACE_WITH_GROQ_API_KEY
GROQ_BASE_URL=https://api.groq.com/openai/v1
GROQ_MODEL=openai/gpt-oss-120b
GROQ_FALLBACK_MODEL=llama-3.3-70b-versatile
GROQ_FAST_FALLBACK_MODEL=llama-3.1-8b-instant
GROQ_TIMEOUT_SECONDS=45

# ── Keep-Alive Self-Ping (Render only) ─────────────────────────────────────────
# Leave BLANK on Hostinger VPS so background keep-alive stays disabled under systemd
BACKEND_PUBLIC_URL=
```

> **Removed / Legacy Variable Note:** Earlier guides listed `ENABLE_SWEEP_JOBS=false`. That setting does **not** exist in `backend/app/core/config.py`. Background sweeps (`overdue_sweep_loop`, `reminders_loop`, `low_availability_loop`, `selfie_sweep_loop`) start inside FastAPI's `lifespan` automatically; simply keep `--workers 1`.

### 5.4 Run Alembic Migrations & Production Seed

```bash
cd /var/www/digitalmyhotels/backend
source .venv/bin/activate

# 1. Apply all database migrations
alembic upgrade head

# 2. Seed production subscription plans (plan-1m, plan-3m, plan-6m, plan-12m)
python -m scripts.seed_plans

# 3. Seed Super Admin account ONLY (no demo hotel data)
python -m scripts.seed_superadmin
```

> **Production vs Demo Seeding:**
> - Use **`scripts.seed_plans` + `scripts.seed_superadmin`** on live production. Log in immediately and change the seeded Super Admin password.
> - Use `scripts.seed` / `scripts.seed_demo` **ONLY** on QA/demo environments (they create a sample *"Meridian Court"* hotel and demo logins).

### 5.5 Configure Backend Systemd Service

Create `/etc/systemd/system/digitalmyhotels-api.service`:

```ini
[Unit]
Description=DigitalMyHotels FastAPI Backend
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=www-data
Group=www-data
WorkingDirectory=/var/www/digitalmyhotels/backend
EnvironmentFile=/var/www/digitalmyhotels/backend/.env
ExecStart=/var/www/digitalmyhotels/backend/.venv/bin/uvicorn app.main:app \
  --host 127.0.0.1 \
  --port 4050 \
  --workers 1 \
  --proxy-headers \
  --forwarded-allow-ips=127.0.0.1
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Ensure `www-data` (or your CloudPanel runtime user) owns the uploads directory and `.venv` is readable:

```bash
sudo chown -R www-data:www-data /var/lib/digitalmyhotels/uploads
sudo chmod -R a+rX /var/www/digitalmyhotels/backend/.venv

sudo systemctl daemon-reload
sudo systemctl enable --now digitalmyhotels-api
sudo systemctl status digitalmyhotels-api
```

Verify backend is listening and database checkout is healthy:

```bash
curl -i http://127.0.0.1:4050/health
curl -i http://127.0.0.1:4050/health/db
```

Expected: HTTP `200 OK` JSON with `"status":"ok"` on both endpoints. If `/health` fails, check `sudo journalctl -u digitalmyhotels-api -n 80 --no-pager` before continuing.

---

## 6. Frontend Setup (`Next.js 15` on `127.0.0.1:4000`)

### 6.1 Create `/var/www/digitalmyhotels/frontend/.env.production`

```ini
NODE_ENV=production

# MUST remain empty so browser calls stay same-origin (/api/v1/*)
NEXT_PUBLIC_API_URL=

# Server-side proxy target pointing to local FastAPI (port 4050)
# Required at BOTH `npm run build` time (next.config.ts rewrites) AND PM2 runtime (auth/SSE route handlers)
API_PROXY_TARGET=http://127.0.0.1:4050

# Optional idle auto-logout (true/false)
NEXT_PUBLIC_ENABLE_IDLE_LOGOUT=false
```

### 6.2 Install Dependencies & Build Inside `frontend/`

```bash
cd /var/www/digitalmyhotels/frontend
npm install

# CRITICAL: Export .env.production BEFORE `npm run build` so next.config.ts bakes
# `API_PROXY_TARGET=http://127.0.0.1:4050` into .next/routes-manifest.json!
set -a
source .env.production
set +a

npm run build
```

Verify baked proxy target inside `.next/routes-manifest.json` (must show `http://127.0.0.1:4050`, NOT `8001`!):

```bash
grep -o "http://127.0.0.1:[0-9]*" .next/routes-manifest.json | head -n 5
```

### 6.3 Configure PM2 (`/var/www/digitalmyhotels/frontend/ecosystem.config.cjs`)

Using `.cjs` avoids ESM `require`/`module.exports` issues if Node resolves module format cleanly:

```javascript
module.exports = {
  apps: [
    {
      name: "digitalmyhotels-web",
      cwd: "/var/www/digitalmyhotels/frontend",
      script: "node_modules/.bin/next",
      args: "start -p 4000 -H 127.0.0.1",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_memory_restart: "768M",
      env: {
        NODE_ENV: "production",
        PORT: 4000,
        NEXT_PUBLIC_API_URL: "",
        API_PROXY_TARGET: "http://127.0.0.1:4050",
        NEXT_PUBLIC_ENABLE_IDLE_LOGOUT: "false",
      },
    },
  ],
};
```

Start & persist PM2:

```bash
cd /var/www/digitalmyhotels/frontend
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup   # Run the printed `sudo env PATH=...` command if not already enabled
```

Verify the Next.js -> FastAPI handshake locally BEFORE touching Nginx:

```bash
# 1. Tests `next.config.ts` build-time rewrite proxy (/health -> 127.0.0.1:4050/health)
curl -i http://127.0.0.1:4000/health

# 2. Tests Next.js custom auth Route Handler (/api/v1/auth/login -> 127.0.0.1:4050)
curl -i -X POST http://127.0.0.1:4000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"handshake-check@example.com","password":"test"}'
```

- **If `/health` returns `500` or connection refused on `8001`:** `.next` was built without `API_PROXY_TARGET=http://127.0.0.1:4050`. Re-run Step 6.2 and `pm2 restart digitalmyhotels-web --update-env`.
- **If `/api/v1/auth/login` returns `503 backend_unavailable`:** PM2 does not have `API_PROXY_TARGET=http://127.0.0.1:4050` in runtime `env`, or `digitalmyhotels-api` service is down.
- **If `/api/v1/auth/login` returns `401` JSON (`{"error":{"code":"invalid_credentials",...}}`):** **Backend handshake is 100% working!**

---

## 7. Nginx Reverse Proxy & SSL Configuration

Create `/etc/nginx/sites-available/digitalmyhotels.conf`:

```nginx
# Main Hotel Staff & Super Admin Frontend (all browser traffic goes here)
server {
    listen 80;
    server_name app.digitalmyhotels.com;

    # Allow Aadhaar front/back, staff selfie, logo, gallery, and receipt uploads up to 25 MB
    client_max_body_size 25M;

    # Unbuffered SSE stream for DMH Intelligence AI Concierge
    location = /api/v1/assistant/stream {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 120s;
        chunked_transfer_encoding on;
    }

    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 60s;
    }
}

# Direct API vhost (optional — used for direct health monitoring or external API checks)
server {
    listen 80;
    server_name admin.digitalmyhotels.com;

    client_max_body_size 25M;

    location / {
        proxy_pass http://127.0.0.1:4050;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 120s;
    }
}
```

Enable config & issue free TLS certificates with Certbot:

```bash
sudo ln -sf /etc/nginx/sites-available/digitalmyhotels.conf /etc/nginx/sites-enabled/digitalmyhotels.conf
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx

sudo certbot --nginx -d app.digitalmyhotels.com -d admin.digitalmyhotels.com
```

*(If `app.digitalmyhotels.com` is the only DNS A-record pointed at this VPS, omit `-d admin.digitalmyhotels.com` and remove the second `server {}` block.)*

Final public end-to-end verification:

```bash
curl -i https://app.digitalmyhotels.com/health
curl -i https://app.digitalmyhotels.com/health/db
```

---

## 8. Troubleshooting Existing Broken Handshake (Checklist)

> **Already Cloned an Earlier Version?** Run `git pull origin master` BEFORE rebuilding. Recent commits fixed runtime `getBackendOrigin()` + dual-channel `dmh_refresh` cookie/token handling across `/api/v1/auth/{login,refresh,logout}` and `/api/v1/assistant/stream`, trusted loopback `X-Forwarded-For` headers in FastAPI `auth.py` (preventing VPS users from sharing a single `127.0.0.1` rate-limit bucket), disabled Render-only keepalive pings when `BACKEND_PUBLIC_URL` is blank, standardized 20-row pagination across partner/admin tables, and added active subscription details on `/plan` plus `GROQ_FAST_FALLBACK_MODEL=llama-3.1-8b-instant`.

Run these checks on the VPS in order whenever login/API fails:

1. **Check both services are listening on expected ports:**
   ```bash
   ss -tulpn | grep -E '4000|4050|5432'
   ```
   Expected: `127.0.0.1:4050` (`uvicorn`), `127.0.0.1:4000` (`next-server`), `127.0.0.1:5432` (`postgres`).
2. **Check `frontend/.next/routes-manifest.json` did not bake `:8001`:**
   ```bash
   grep -o "http://127.0.0.1:[0-9]*" /var/www/digitalmyhotels/frontend/.next/routes-manifest.json | head -n 5
   ```
   If it prints `8001`, rebuild `frontend` with `API_PROXY_TARGET=http://127.0.0.1:4050` exported!
3. **Check `NEXT_PUBLIC_API_URL` wasn't baked into client bundle:**
   If browser DevTools Network tab shows requests going to `https://admin.digitalmyhotels.com/api/...` instead of `https://app.digitalmyhotels.com/api/...`, clear `NEXT_PUBLIC_API_URL` in `frontend/.env.production` and rebuild `frontend`.
4. **Check PM2 runtime env:**
   ```bash
   pm2 env 0 | grep -E "API_PROXY_TARGET|NODE_ENV|NEXT_PUBLIC_API_URL"
   ```
   Must show `API_PROXY_TARGET: http://127.0.0.1:4050`.
5. **Check Backend startup logs (OpenCV / Secrets / Migrations):**
   ```bash
   sudo journalctl -u digitalmyhotels-api -n 100 --no-pager
   ```
   - `libGL.so.1` error → `sudo apt install -y libgl1 libglib2.0-0`
   - `SECRET_KEY is set to the development default` → fix `backend/.env`
   - `UndefinedTableError` or column errors → run `alembic upgrade head`
6. **Check Nginx config conflict (Hostinger CloudPanel):**
   In CloudPanel, a site vhost often routes `/` to static HTML or wrong port unless updated via CloudPanel Vhost Editor. Make sure CloudPanel's vhost proxies `app.digitalmyhotels.com/` to `http://127.0.0.1:4000` and does NOT intercept `/api/` with a static directory rule!
7. **Check HTTPS + `X-Forwarded-For` & DMH Intelligence SSE stream:**
   Ensure Nginx sets `X-Real-IP`, `X-Forwarded-For`, and `X-Forwarded-Proto $scheme`, and that Certbot TLS is enabled (`NODE_ENV=production` marks `dmh_refresh` cookies `Secure`). For AI Concierge errors, confirm `GROQ_API_KEY` and `GROQ_FAST_FALLBACK_MODEL=llama-3.1-8b-instant` are in `backend/.env` and Nginx disables buffering on `location = /api/v1/assistant/stream`.

---

## 9. Routine Deployment / Update Procedure

```bash
cd /var/www/digitalmyhotels
git pull origin master

# 1. Backend deps + DB migrations + restart
cd backend
source .venv/bin/activate
pip install -r requirements.txt
alembic upgrade head
sudo systemctl restart digitalmyhotels-api

# 2. Frontend deps + rebuild with .env.production + PM2 reload
cd ../frontend
npm install
set -a && source .env.production && set +a
npm run build
pm2 reload digitalmyhotels-web --update-env
```
