# Productivity Backend

TypeScript REST API for the Productivity task planner and its companion Electron reminder app. The service provides account sessions, tasks, recurring routines, reminders, notes, productivity history and analytics, friend productivity sharing, and a Gemini backed assistant that can propose task plans for approval.

The API is an Express application backed by PostgreSQL. It is designed to be deployed as a single HTTP service; it does not start a separate queue worker or require Redis for the routes currently registered in the application. 

## Technology

- Node.js with TypeScript, ES modules, and `tsx` for local execution
- Express 5, Helmet, CORS, `express-rate-limit`, and Pino HTTP logging
- PostgreSQL accessed through TypeORM and the `pg` driver
- Zod request validation and bcrypt password hashing
- JWT access and refresh tokens; Google Identity Services ID-token verification
- Google Gemini through `@google/genai`
- Node's built-in test runner for the `.mjs` test files
- Electron 45 desktop companion under `desktop/`

## Architecture and layout

Requests enter `src/app.ts`, which configures security headers, origin checks, credentialed CORS, JSON parsing, request logging, rate limiting, the health route, and API routers. `src/server.ts` validates required JWT configuration, connects to PostgreSQL, starts Express, and closes the server and database connection on shutdown.

The code is organized by responsibility:

```text
src/
  app.ts, server.ts       Express setup and process lifecycle
  routes/                 URL and HTTP method registration
  controllers/            HTTP validation, status codes, and JSON responses
  services/               Domain logic and database transactions
  entities/               TypeORM entity mappings
  migrations/             Explicit PostgreSQL schema changes
  middlewares/            Authentication middleware
  validators/             Zod request schemas
  config/                 Database, JWT, Google, Gemini, cookie, and logger setup
  types/                  Express request typing
desktop/                  Separate Electron Windows reminder companion
tests/                    Node test-runner tests
docs/                     Historical tracking design/cutover notes
```

Controllers validate user input and translate domain errors into HTTP responses. Services own database operations and domain rules. Authenticated requests set `request.auth.userId`; service queries scope user-owned records to that identity. Zod rejects malformed or unexpected request fields in the strict schemas.

## Features

### Tasks, routines, reminders, and notes

- Tasks belong to a user and a calendar date, can have an optional local scheduled time, and use `pending` or `completed` status. Completion and reopening are recorded as activity events for analytics.
- Routines recur on selected ISO weekdays (1 = Monday through 7 = Sunday), with a date range, optional scheduled time, and active state. Routine edits are historically versioned. Routine occurrences are represented in the task planner and routine completion history.
- Reminders have a title, timezone-aware `scheduled_at` timestamp, a status (`scheduled`, `sent`, or `cancelled`), and an optional task association. The current backend schema supports task-targeted reminders; the Electron companion polls these records and updates their status through this API.
- Notes support create, list/search with pagination, fetch, edit, and delete.

### Time zones and analytics

Each user has an IANA time zone. A change is scheduled to take effect at the next local midnight, recorded as a time-zone version, and existing routine history is versioned across that boundary. Date-based task and analytics behavior follows the user's calendar rather than assuming the server's local time zone.

Analytics report scheduled end-of-day productivity separately from actual completion events. They include coverage metadata because trustworthy historical reconstruction starts at the tracking cutover; older dates may have baseline-only or unavailable data. Weekly and monthly results compare the selected period with the prior period, and comparison deltas are available only when both periods are fully covered.

### Friends and sharing

Users can set a unique username, search for users, create and revoke invitation links, send/respond to friend requests, block/unblock users, and view a leaderboard. Friends can view each other's daily, weekly, and monthly productivity summaries. Invitation tokens are encrypted at rest using `INVITATION_LINK_ENCRYPTION_KEY`.

### Assistant

Authenticated users can chat with the Gemini-backed assistant and list, read, or delete saved conversations. The assistant has server-side productivity tools and can create a draft task plan. A draft is persisted and is only applied to the user's planner after the explicit plan approval endpoint succeeds. Assistant routes have an additional per-user limit of 20 requests per hour. Missing Gemini configuration returns a service-unavailable response; provider throttling and timeouts are mapped to retryable API errors.

## Authentication and authorization

Registration and password login validate email/password input, hash passwords with bcrypt (12 rounds), and issue a 15-minute access JWT plus a seven-day refresh JWT. Refresh-token hashes, expiry, and revocation state are stored in `refresh_tokens`; refresh rotates the token, while logout revokes all refresh tokens for that user. Access and refresh JWTs are signed with separate HS256 secrets.

For browser clients, tokens are set in `HttpOnly` cookies named `productivity_access` and `productivity_refresh`; the normal JSON response includes the user (or `{ "ok": true }` on refresh), not the raw tokens. Cookie `SameSite` defaults to `lax` outside production and `none` in production, with `Secure` in production. Set `AUTH_COOKIE_SAME_SITE` to `lax`, `strict`, or `none` when needed for the deployment topology. Cross-site cookies require HTTPS.

The Electron client sends `X-Client-Type: productivity-desktop`. This opts authentication endpoints into returning token pairs in JSON for the desktop main process, which stores them using Electron `safeStorage`; refresh requests can submit the refresh token in JSON. The desktop client also sends access tokens as `Authorization: Bearer …`. The authentication middleware accepts either the access cookie or a Bearer token. Google sign-in verifies the Google ID token against `GOOGLE_CLIENT_ID`; it is available through `/api/auth/google`, while the current desktop login flow supports email/password.

All non-auth routes listed below require authentication. Authorization is per-user: record IDs do not grant access to another user's data. Friend analytics additionally require the appropriate friendship relationship. Credentialed browser requests must use an origin included in `FRONTEND_ORIGINS`; requests with a disallowed `Origin` receive `403`.

## Database and migrations

The configured TypeORM `DataSource` uses PostgreSQL, loads entities exported from `src/entities/index.ts`, and finds migrations beside the source or compiled database module. `synchronize` is disabled: schema changes must be made through migrations. Migrations run one at a time in TypeORM's `typeorm_migrations` table.

The principal current tables cover:

- `users`, `refresh_tokens`
- `tasks`, `routines`, `routine_weekdays`, `routine_completions`, `reminders`, `notifications`, `notes`
- `task_activity_events`, `routine_versions`, `routine_version_weekdays`, `user_time_zone_versions`
- `friend_requests`, `friendships`, `user_invitation_links`, `user_blocks`
- `assistant_conversations`, `assistant_messages`, `assistant_task_plans`, `assistant_task_plan_items`

The initial schema migration also creates legacy productivity tables (including categories/tags, habits, goals, journals, and focus/time logs). The task-planner restructuring migration transforms legacy task/habit data and creates the current routine, reminder, and task model; not every table from the original schema has a current TypeORM entity or API route. Review the migration files before applying them to an existing database.

Migration history, in execution order, is:

1. `InitialSchema` — original user and productivity tables.
2. `CreateRefreshTokens` — persisted refresh-token hashes.
3. `RestructureTaskPlanner` — date-based tasks, routines, reminders, notification linkage, and indexes; includes preflight checks for legacy values.
4. `RoutineCompletionOnTasks` — routine-linked tasks and routine completion records; associates reminders with users.
5. `CreateHistoricalTracking` — task activity, routine versions, and time-zone versions.
6. `AddRoutineSoftDelete` — routine deletion timestamp.
7. `CreateAssistantConversations` — assistant conversations and messages.
8. `CreateFriendsSocial` — usernames, requests, friendships, invitation links, and blocks.
9. `CreateAssistantTaskPlans` — assistant draft plans/items and message metadata.
10. `AddGoogleAuthentication` — Google identity on users and optional password hashes.
11. `AddReminderTitle` — required reminder title, defaulting to `Reminder`.

Use `npm run migration:show` before applying schema updates. The restructure migration intentionally aborts if legacy rows contain unmappable task statuses, non-daily habit frequencies, missing expected tables, or case-insensitive duplicate emails; resolve those conditions before retrying.

## HTTP API

Base path is `/api`; the health endpoint is `/health`. Successful responses are JSON unless an endpoint documents `204 No Content`. Errors use an object such as `{ "error": "…" }`; validation errors commonly include `details` with field-level messages. There is no single collection envelope convention: list responses may be arrays or named objects such as `{ "requests": [...] }`, as noted below.

### Health

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | No | Returns server/database status. `200` with `{ "status": "ok", "server": "up", "database": "connected" }` when connected, otherwise `503`. |

### Authentication (`/api/auth`)

| Method and path | Purpose |
| --- | --- |
| `POST /register` | Create account; body accepts `email`, `password`, optional `username`, `first_name`, `last_name`. Returns `201`; web receives `{ user }`, desktop token client receives `{ user, accessToken, refreshToken }`. |
| `POST /login` | Body: `email`, `password`. Returns `200` with the same web/desktop response distinction. |
| `POST /google` | Body: `{ "credential": "<Google ID token>" }`; verifies and signs in the Google identity, returns `{ user }`. |
| `POST /refresh` | Web uses the refresh cookie. Desktop sends `X-Client-Type: productivity-desktop` and body `{ "refreshToken": "…" }`; desktop receives rotated tokens. |
| `POST /logout` | Authenticated; revokes every refresh token for the user and clears cookies. |

### Account (`/api/users`)

| Method and path | Purpose |
| --- | --- |
| `GET /me` | Return current user's public profile. |
| `PATCH /me/time-zone` | Body `{ "time_zone": "America/New_York" }`; schedule the time-zone change for the next local midnight. |
| `PATCH /me/username` | Body `{ "username": "name_123" }`; update the unique username used by friend search. |

### Tasks (`/api/tasks`)

| Method and path | Purpose |
| --- | --- |
| `POST /` | Create task. Body includes `title`, `task_date` (`YYYY-MM-DD`), optional `description`, `scheduled_time`. Returns `201` and the task. |
| `GET /?date=YYYY-MM-DD` | List planner tasks for a date. |
| `PATCH /:id` | Update task fields. |
| `PATCH /:id/status` | Body `{ "status": "pending" | "completed" }`; records the status activity. |
| `DELETE /:id` | Delete task; returns `204`. |

### Routines (`/api/routines`)

| Method and path | Purpose |
| --- | --- |
| `POST /` | Create routine. Body includes `title`, `starts_on`, `weekdays` (ISO weekday integers); optional `description`, `scheduled_time`, `ends_on`, `is_active`. |
| `GET /` | List user's routines. |
| `GET /:id` | Fetch one routine. |
| `PATCH /:id` | Update routine; changes are recorded in historical versions. |
| `DELETE /:id` | Soft-delete routine; returns `204`. |

### Reminders (`/api/reminders`)

| Method and path | Purpose |
| --- | --- |
| `POST /` | Create reminder. Body: `scheduled_at` (ISO datetime with offset), optional `title`, `task_id`. Returns `201`. |
| `GET /` | List user's reminders; used by Electron sync. |
| `GET /:id` | Fetch one reminder. |
| `PATCH /:id` | Update reminder fields, including status `scheduled`, `sent`, or `cancelled`. |
| `DELETE /:id` | Delete reminder; returns `204`. |

### Notes (`/api/notes`)

| Method and path | Purpose |
| --- | --- |
| `POST /` | Create note with `title` and `content`; returns `201`. |
| `GET /?search=…&page=1&limit=10` | List/search notes. `limit` is capped at 100. |
| `GET /:id` | Fetch one note. |
| `PATCH /:id` | Update `title` and/or `content`. |
| `DELETE /:id` | Delete note; returns `204`. |

### Analytics (`/api/analytics`)

| Method and path | Purpose |
| --- | --- |
| `GET /productivity/daily?date=YYYY-MM-DD` | Daily scheduled productivity, actual activity, and tracking coverage. |
| `GET /productivity/weekly?startDate=YYYY-MM-DD` | Seven-day period from `startDate`, previous-week comparison, and daily reports. |
| `GET /productivity/monthly?year=YYYY&month=M` | Calendar month, previous-month comparison, and daily reports. |

Analytics payloads include `coverage`, `scheduledProductivity`, `actualCompletionActivity`, and period-level `totals`, `daily`, and comparison fields where applicable. Coverage can be `full`, `partial`, `unavailable`, or `future`; unavailable scheduled totals are `null`, not treated as zero.

### Friends (`/api/friends`)

| Method and path | Purpose |
| --- | --- |
| `GET /search?q=username` | Search by username (`q` must be at least two characters). Returns `{ users }`. |
| `GET /invitation-link` | Get or create the current user's shareable invitation link. |
| `DELETE /invitation-link` | Revoke invitation link. |
| `GET /invitation/:token` | Validate invitation link for the signed-in user. |
| `POST /requests` | Send request; body `{ "receiverId": 123 }`. |
| `GET /requests/received`, `GET /requests/sent` | List incoming or outgoing requests; return `{ requests }`. |
| `PATCH /requests/:id/accept`, `PATCH /requests/:id/reject` | Respond to a received request. |
| `DELETE /requests/:id` | Cancel a sent request. |
| `GET /` | List friends; returns `{ friends }`. |
| `DELETE /:friendId` | Remove a friend. |
| `POST /:userId/block`, `DELETE /:userId/block` | Block or unblock a user. |
| `GET /blocked` | List blocked users; returns `{ users }`. |
| `GET /leaderboard?period=weekly\|monthly` | Friend leaderboard for the selected period; returns `{ period, leaderboard }`. |
| `GET /:friendId/productivity/daily?date=YYYY-MM-DD` | View a friend's daily report. |
| `GET /:friendId/productivity/weekly?startDate=YYYY-MM-DD` | View a friend's weekly report. |
| `GET /:friendId/productivity/monthly?year=YYYY&month=M` | View a friend's monthly report. |

### Assistant (`/api/assistant`)

| Method and path | Purpose |
| --- | --- |
| `POST /chat` | Body `{ "message": "…", "conversationId": "<optional UUID>" }`; creates/continues a saved conversation and returns the assistant result, which may include a draft plan. |
| `POST /plans/:planId/approve` | Approve an assistant-generated plan and apply its task items. |
| `GET /conversations?page=1&limit=20` | List conversations (`limit` max 50). |
| `GET /conversations/:id?limit=50` | Fetch conversation and messages (`limit` max 100). |
| `DELETE /conversations/:id` | Delete conversation; returns `204`. |

For exact optional fields and validation limits, see the corresponding files in `src/validators/` and controller response handling in `src/controllers/`.

### Example

With a browser session cookie already set, a task creation request looks like:

```http
POST /api/tasks
Content-Type: application/json
Cookie: productivity_access=<access-token>

{
  "title": "Review project notes",
  "task_date": "2026-12-12",
  "scheduled_time": "09:30"
}
```

An unauthenticated protected request returns `401` with `{ "error": "Unauthorized" }`. Invalid request bodies return `400` with an error and, for schema validation, a `details` object. Unhandled server errors return `500` with `{ "error": "Internal server error" }`; details are logged without request query strings or response headers.

## Configuration

Copy `.env.example` to `.env` and provide environment-specific values. Never commit `.env` or put real credentials in documentation, source, or desktop packages.

| Variable | Required | Description |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection URL. SSL query parameters may be used for hosted PostgreSQL. |
| `DIRECT_URL` | No | Optional direct, non-pooled PostgreSQL URL for tools. The runtime data source uses `DATABASE_URL`. |
| `PORT` | No | HTTP listen port; defaults to `3000`, must be 1–65535. |
| `FRONTEND_ORIGINS` | No | Comma-separated exact browser origins. Defaults to `http://localhost:5173,http://localhost:3000`. Include the deployed frontend origin for credentialed CORS. |
| `JWT_ACCESS_SECRET` | Yes | Unique random secret, at least 32 characters. |
| `JWT_REFRESH_SECRET` | Yes | Different unique random secret, at least 32 characters. |
| `AUTH_COOKIE_SAME_SITE` | No | Cookie policy `lax`, `strict`, or `none`; defaults to `lax` outside production and `none` in production. |
| `GOOGLE_CLIENT_ID` | For Google sign-in | Google Identity Services OAuth 2.0 Web client ID used as the ID-token audience. |
| `GEMINI_API_KEY` | For assistant | Gemini API credential. Assistant requests report unavailable when it is not configured. |
| `GEMINI_MODEL` | No | Gemini model name; defaults to `gemini-3.8-flash`. |
| `APP_BASE_URL` | No | Base URL used to build invitation links; defaults to `http://localhost:3001`. |
| `INVITATION_LINK_ENCRYPTION_KEY` | For invitation links | Base64-encoded 32-byte key for encrypting invitation-link tokens at rest. |
| `LOG_LEVEL` | No | Pino log level; defaults to `info`. |
| `NODE_ENV` | Runtime | In production, enables production cookie defaults and secure cookies. |

Example `.env` with placeholders only:

```dotenv
DATABASE_URL=postgresql://<user>:<password>@localhost:5432/productivity_db
DIRECT_URL=postgresql://<user>:<password>@localhost:5432/productivity_db
PORT=3000
FRONTEND_ORIGINS=http://localhost:3001
JWT_ACCESS_SECRET=<unique-random-secret-at-least-32-characters>
JWT_REFRESH_SECRET=<different-random-secret-at-least-32-characters>
GOOGLE_CLIENT_ID=<google-oauth-web-client-id>
GEMINI_API_KEY=<gemini-api-key>
GEMINI_MODEL=gemini-3.8-flash
APP_BASE_URL=http://localhost:3001
INVITATION_LINK_ENCRYPTION_KEY=<base64-encoded-32-byte-key>
```

`DATABASE_URL`, valid JWT secrets, and a reachable database are required to start the server. Google and Gemini settings are feature-specific; invitation links require their encryption key. Keep production secrets in the hosting provider's secret manager.

## Local development

Requirements: a supported Node.js runtime, npm, and a PostgreSQL database. From the repository root:

```sh
npm install
Copy-Item .env.example .env # PowerShell; edit .env with local values
npm run migration:up
npm run dev
```

The API listens on `http://localhost:3000` by default. `npm run dev` runs `tsx watch src/server.ts`; the server will not start until PostgreSQL and the required JWT configuration are valid.

Available backend scripts:

```sh
npm run dev                 # Watch and run TypeScript server
npm run build               # Compile src/ to dist/
npm start                   # Run compiled dist/server.js
npm run migration:show      # Show migration state
npm run migration:up        # Apply migrations using TypeScript source
npm run migration:down      # Revert the latest migration
npm run migration:create    # Generate a migration from entity changes
npm run migration:up:prod   # Apply compiled migrations from dist/
```

Because schema synchronization is disabled, building the app does not update the database. Review generated migrations and apply them explicitly.

## Tests

The root package does not define an `npm test` script. Tests are `.mjs` files using Node's built-in test runner and can be invoked with:

```sh
node --test tests/*.test.mjs
```

Some tests are unit/regression tests; files named `*.integration.test.mjs` exercise integrations and may need a configured database and/or external Google/Gemini credentials. Read the setup and conditional-skip logic in each test before running integration cases. Do not use production credentials for local tests.

## Production deployment

1. Provision PostgreSQL and configure `DATABASE_URL`, distinct strong JWT secrets, `PORT` as required by the host, and all feature credentials needed by the deployment.
2. Set `NODE_ENV=production`, `FRONTEND_ORIGINS` to the exact production frontend origins, and `APP_BASE_URL` to the public website origin. For a cross-site web/API deployment, serve both over HTTPS and use the production cookie settings (`SameSite=None; Secure`).
3. Build and migrate from the repository root:

   ```sh
   npm ci
   npm run build
   npm run migration:up:prod
   npm start
   ```

4. Configure the platform health check to `GET /health`. It returns `200` only when the startup database connection is healthy. The server handles `SIGINT` and `SIGTERM` by closing HTTP and database connections.

Run migrations as a controlled deployment step using a database role with schema-change permissions. Back up production data before migrations, especially when applying the task-planner restructuring migration to a legacy database.

## Electron desktop integration

`desktop/` is a separate Windows Electron app focused on keeping reminders active from the system tray. It is not required to run the backend. It uses the backend's login, refresh, logout, and reminder endpoints; polls reminders every 20 seconds; and updates reminder status through `PATCH /api/reminders/:id`. Notification/sound choices, snooze state, and duplicate-delivery tracking are local to the Windows user. The backend does not store desktop delivery mode or audio preferences.

The Electron main process handles tokens and stores them with Electron `safeStorage`; the renderer accesses only a narrow preload API. Production builds embed the API origin in `desktop/dist/backend-config.json`, which contains an origin but no credentials. The builder defaults to the production service origin; `PRODUCTIVITY_BACKEND_URL` can select another HTTPS origin. For local desktop development, the desktop README documents the localhost flow.

From `desktop/` on Windows:

```powershell
npm install
npm run start
```

Create a production installer by setting the backend origin and running the packaging scripts:

```powershell
$env:PRODUCTIVITY_BACKEND_URL = "https://api.example.com"
npm run dist:win   # NSIS installer
npm run dist:msix  # x64 MSIX
```

The API origin must be HTTPS for production packaging; local development permits localhost HTTP. Installers are written under `desktop/release/`. See [desktop/README.md](desktop/README.md) for Windows packaging and reminder-delivery details.
