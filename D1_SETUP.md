# DigiShot Cloudflare D1 Waitlist Backend & Database Guide

This guide documents the setup, migration, and integration of the production-grade **Cloudflare D1 SQLite** database and edge API for the DigiShot Drop Waitlist, completely replacing the legacy Formspree endpoint (`https://formspree.io/f/mqpaljal`) and providing 100% compliant, honest, and dark-pattern-free registration.

---

## 1. Architecture Overview

### Why Cloudflare D1 Replaces Formspree
- **Privacy & Security**: Eliminates public submission exposure to 3rd-party Formspree endpoints.
- **Edge Latency**: Runs on Cloudflare's global edge close to the user with SQLite read/write speeds.
- **Sequential Registration**: Automatically records signups in honest sequential order with zero artificial offset.
- **Graceful Duplicate Handling**: If a user submits their email twice, the system returns their existing reservation and discount code without throwing database errors.
- **Geographic Enrichment**: Automatically captures visitor country (`cf-ipcountry`) for localized drop logistics.
- **Zero Fixed Infrastructure Cost**: Cloudflare D1 offers generous free tier limits (5M rows read / 100k rows written per day).

---

## 2. Quick Setup Instructions

### Prerequisites
Make sure you have Node.js 18+ and `wrangler` installed:
```bash
npm install -g wrangler
# or run via npx
```

### Step 1: Create the D1 Database
Run the following command to provision the D1 database on your Cloudflare account:

```bash
npx wrangler d1 create digishot-db
```

Output will look like:
```text
✅ Successfully created DB 'digishot-db' in region APAC
Created your database using D1's new storage backend.

[[d1_databases]]
binding = "DB"
database_name = "digishot-db"
database_id = "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
```

### Step 2: Configure `wrangler.toml`
Open `gemini-output/wrangler.toml` and update `database_id` with the ID generated in Step 1:

```toml
[[d1_databases]]
binding = "DB"
database_name = "digishot-db"
database_id = "a1b2c3d4-e5f6-7890-abcd-ef1234567890" # <-- Paste your database_id here
migrations_dir = "migrations"
```

### Step 3: Run Database Migrations

#### Local Testing (In-Memory / Local SQLite):
```bash
npx wrangler d1 migrations apply digishot-db --local
```

#### Production Deployment (Cloudflare Global Edge):
```bash
npx wrangler d1 migrations apply digishot-db --remote
```

---

## 3. Local Development

### Option A: Cloudflare Pages Mode
If deploying DigiShot as Cloudflare Pages (with `functions/api/waitlist.ts`):
```bash
npx wrangler pages dev public/ --d1 DB=digishot-db
```

### Option B: Cloudflare Worker Mode
If deploying as a standalone Cloudflare Worker (with `worker.ts`):
```bash
npx wrangler dev
```

---

## 4. API Reference Documentation

### Base URL
- **Local Dev**: `http://localhost:8787` (Workers) or `http://localhost:8788` (Pages)
- **Production**: `https://digishot.app` or your deployed Cloudflare domain

---

### Endpoint 1: Join Waitlist (`POST /api/waitlist`)

#### Request Headers
```http
Content-Type: application/json
```

#### Request Payload
| Field | Type | Required | Default | Description |
|---|---|---|---|---|
| `email` | `string` | **Yes** | - | User's email address (RFC-validated & normalized) |
| `name` | `string` | No | `null` | Customer name (up to 100 chars) |
| `phone` | `string` | No | `null` | Phone number for drop SMS alerts |
| `variant` | `string` | No | `'blush'` | Camera color: `'blush'`, `'white'`, `'classic'`, `'purple'`, `'noir'` |
| `discount_code` | `string` | No | `'DROP20'` | Drop promotional coupon code |
| `source` | `string` | No | `'hero'` | Marketing funnel source (`hero`, `modal`, `footer`) |

#### Example cURL: New Signup
```bash
curl -X POST http://localhost:8787/api/waitlist \
  -H "Content-Type: application/json" \
  -d '{
    "email": "sarah.chen@example.com",
    "name": "Sarah Chen",
    "variant": "blush",
    "source": "hero"
  }'
```

#### Response: New Signup (`201 Created` / `200 OK`)
```json
{
  "success": true,
  "discount_code": "DROP20",
  "message": "Úspěšně zařazeno na waitlist",
  "alreadyRegistered": false,
  "data": {
    "id": 1,
    "email": "sarah.chen@example.com",
    "name": "Sarah Chen",
    "variant": "blush",
    "discountCode": "DROP20",
    "source": "hero",
    "ipCountry": "CZ",
    "createdAt": "2026-10-13T08:45:00.000Z"
  }
}
```

---

### Graceful Duplicate Handling (Submitting Same Email Again)

If a user re-enters their email, instead of an error, the API returns HTTP 200 with their existing registration and confirmation:

#### Example cURL: Duplicate Submission
```bash
curl -X POST http://localhost:8787/api/waitlist \
  -H "Content-Type: application/json" \
  -d '{
    "email": "sarah.chen@example.com"
  }'
```

#### Response (`200 OK`)
```json
{
  "success": true,
  "discount_code": "DROP20",
  "message": "Už jsi na waitlistu! Potvrzení a kód jsme ti odeslali na e-mail.",
  "alreadyRegistered": true,
  "data": {
    "id": 1,
    "email": "sarah.chen@example.com",
    "name": "Sarah Chen",
    "variant": "blush",
    "discountCode": "DROP20",
    "createdAt": "2026-10-13T08:45:00.000Z"
  }
}
```

---

### Endpoint 2: Get Waitlist Stats (`GET /api/waitlist`)

#### Example cURL: Public Drop Queue Statistics
```bash
curl -X GET http://localhost:8787/api/waitlist
```

#### Response (`200 OK`)
```json
{
  "success": true,
  "stats": {
    "totalSignups": 28,
    "dropDate": "2025-04-15",
    "discountCode": "DROP20",
    "dropStatus": "queue_active"
  }
}
```

#### Example cURL: Check Existing User by Email
```bash
curl -X GET "http://localhost:8787/api/waitlist?email=sarah.chen@example.com"
```

#### Response (`200 OK`)
```json
{
  "success": true,
  "registered": true,
  "discount_code": "DROP20",
  "message": "Úspěšně zařazeno na waitlist",
  "data": {
    "email": "sarah.chen@example.com",
    "name": "Sarah Chen",
    "variant": "blush",
    "discountCode": "DROP20",
    "createdAt": "2026-10-13T08:45:00.000Z"
  }
}
```

---

### Endpoint 3: Fast Live Count (`GET /api/waitlist/count`)

Designed for real-time drop statistics without artificial inflation:

```bash
curl -X GET http://localhost:8787/api/waitlist/count
```

#### Response (`200 OK`)
```json
{
  "success": true,
  "count": 28
}
```

---

### Endpoint 4: CORS Preflight (`OPTIONS /api/waitlist`)

```bash
curl -X OPTIONS http://localhost:8787/api/waitlist -i
```

#### Response (`204 No Content`)
```http
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Content-Type, Authorization
Access-Control-Max-Age: 86400
```
