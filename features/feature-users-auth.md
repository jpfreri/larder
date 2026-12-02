# Feature: User Accounts, Sessions & Admin

**Branch:** `feature/users-auth`
**App:** Larder (Node.js/Express `server.js` + plain HTML/CSS/vanilla JS `index.html`, JSON file storage in `data/`). No frameworks, no build step, no database server.
**Goal:** Each person signs in and sees only their own Fridge/Pantry/Freezer, recipes, shopping list and calorie log. One built-in Admin can see all users.

Do NOT touch the `backup-2026-12-01-before-cursor` folder. Never commit `.env`.

---

## User stories

- **US-1 Register:** a new user creates an account with first name, last name, email, username and password, then lands in their own (empty) Larder.
- **US-2 Sign in:** a registered user signs in with **username + password**.
- **US-3 Stay signed in:** refreshing the page keeps the user signed in while the session is valid.
- **US-4 Sign out:** a **Sign out** button in the header ends the session on the server and in the browser.
- **US-5 Block unauthenticated access:** without a valid session the app shows only Login/Register, and every `/api/*` data route returns `401`.
- **US-6 Private data:** each user's inventory, recipes, shopping list, meal/calorie log, water and preferences are separate. No user can read or change another user's data.
- **US-7 Admin:** the Admin sees an **Admin** tab listing all users. Regular users never see that tab and get `403` from admin routes.

---

## Requirements

- **FR-01** Login uses **username + password**. Usernames are stored lowercase and are unique. Emails are unique.
- **FR-02** Registration collects fName, lName, email, username, password and confirm password. New users always get role `user`. Nobody can register as admin from the form.
- **FR-03** Passwords are hashed with **bcrypt** (`SALT_ROUNDS = 10`). Hashes are never returned by any API.
- **FR-04** Sessions: on login/register the server creates a random token (or a JWT) and stores it server-side in `data/sessions.json` with `userId` and `expirationDate`. The client sends `Authorization: Bearer <token>`.
- **FR-05** Sessions last **24 hours**. Logging in again reuses a non-expired session for that user.
- **FR-06** Auth middleware resolves the token to exactly one user and sets `req.user`. Missing, expired or revoked tokens return `401 { "message": "Please sign in again." }`.
- **FR-07** Per-user data: store each user's kitchen in `data/users/<userId>.json` (same shape as today's `data/larder.json`). Every existing route (`/api/state`, items, recipes, shopping list, prefs, chef, barcode) reads and writes only `req.user`'s file. A new user starts empty (no sample items).
- **FR-08** Migration: on first start after this change, if `data/larder.json` exists, move its contents into the Admin's file so existing data isn't lost. Keep a copy as `data/larder.pre-users.json`.
- **FR-09** Built-in Admin account, created on server start if it doesn't exist:
  - username: `LarderA` (stored as `lardera`), password: `LarderAdmin!1`, role `admin`, fName `Larder`, lName `Admin`, email `admin@larder.local`.
  - Read the values from `.env` (`ADMIN_USERNAME`, `ADMIN_PASSWORD`) with those as defaults, and add both to `.env.example`. Hash the password with bcrypt. Never log it.
- **FR-10** Admin can see all users: `GET /api/admin/users` returns every user's id, fName, lName, email, username, role, created date, item count and last sign-in. No passwords or tokens.
- **FR-11** Front-end session: store the login payload in `localStorage` key `larder.user`. On a `401` from any API call, clear it and show Login.
- **FR-12** Validation messages (client and server; reject whitespace-only fields):
  - "First name is required." / "Last name is required."
  - "Email is required." / "Enter a valid email address." (regex `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`)
  - "Username is required." / "Password is required."
  - "Password must be at least 8 characters." / "Passwords do not match."
  - Duplicate username → `400 "Username is already taken."`, duplicate email → `400 "Email is already registered."`
  - Wrong username or password → `401 "Invalid username or password."` (same message for both)

---

## API

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | No | Create account, return session payload (`201`) |
| POST | `/api/auth/login` | No | Sign in, return session payload (`200`) |
| POST | `/api/auth/logout` | Yes | Delete the current session |
| GET | `/api/auth/me` | Yes | Return the current user (used on page load) |
| GET | `/api/admin/users` | Admin | List all users (`403` for non-admins) |
| all existing `/api/*` data routes | | Yes | Now scoped to `req.user` |

`/api/health` stays public. Login/register success payload (flat JSON):

```json
{ "userId": 1, "username": "jdoe", "email": "jdoe@example.com", "fName": "Jane", "lName": "Doe", "role": "user", "token": "<token>" }
```

Errors: `{ "message": "..." }` with the right status code.

---

## Screens (keep Larder's cozy espresso/gold look and the Pantry L logo)

- **Login:** username, password, **Sign in** button (shows loading while waiting), link to Register, inline error box on failure.
- **Register:** first name, last name, email, username, password, confirm password, **Create account**, link to Login. Validate before calling the API.
- **Header:** show "Hi, <first name>" and **Sign out** only when signed in. Nav items are filtered by role: everyone sees Inventory, Recipes, Shopping List, Calories; only `admin` sees **Admin**.
- **Admin tab:** a table/cards of all users (name, username, email, role, items, joined, last sign-in) with a search box. Admins can promote, demote, or delete other accounts from this tab (`PATCH /api/admin/users/:id/role`, `DELETE /api/admin/users/:id`). They cannot change themselves, the main `LarderA` account, or the last remaining admin.
- Signed-in users who open Login are sent to Inventory. Signed-out users who open any app tab are sent to Login.
- Responsive on phone and laptop, accessible labels and focus states.

---

## Tests (`npm test`, use `node --test` + `supertest`; add them as devDependencies)

Write one test per item:

1. Register with valid info → `201`, payload has token/role, password stored as bcrypt hash.
2. Register with missing email / bad email / short password / missing username → `400` with the messages above.
3. Duplicate username and duplicate email → `400`.
4. Login valid → `200`. Wrong password → `401 "Invalid username or password."`.
5. Login twice reuses the same non-expired session.
6. `/api/state` without token → `401`. With an expired token → `401`.
7. Logout deletes the session; the old token then gets `401`.
8. Data isolation: user A adds an item; user B's `/api/state` doesn't contain it, and B can't edit or delete A's item by id (`404`, no hint that it exists).
9. Admin seed: `LarderA` / `LarderAdmin!1` can log in and has role `admin`.
10. `GET /api/admin/users` → `200` for admin with no password fields, `403` for a normal user, `401` with no token.

Tests must use a temporary data folder, not the real `data/`.

---

## Out of scope

Password reset, email verification, social login. Promoting, demoting, and deleting accounts is done from the Admin tab.

---

## Definition of done

- Everything above works; `npm test` passes.
- Manual pass: register → add an item → sign out → sign in as `LarderA` → Admin tab shows the new user → the item isn't in the admin's inventory.
- README.md updated (how to sign in, admin account, new `.env` keys). ResourcesUsed.md lists bcrypt (and jsonwebtoken if used).
- No console errors. Voice stays removed.
