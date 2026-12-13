# SOP: Give a new client access to their CRM

**Who:** Forge Forward team member onboarding a client.
**When:** after the client's sub-account exists in HighLevel (created from the snapshot) and their custom values are filled in (see `docs/sop-step-4-add-client-to-crm.md`, Step 3).
**Time:** about 15 minutes with the client on a call.
**Result:** the owner is signed in to their own CRM on their computer and phone, and it opens from an app icon with their name, logo and colors.

The client uses **one login: their HighLevel email and password.** Every CRM comes from one HighLevel sub-account and opens from the **CRM** item in that sub-account's left menu, or from their own sign-in link.

**Forge Forward team (agency logins):** open any client's sub-account in HighLevel and click **CRM**. You are signed in to that client's CRM with full access (the same as the owner), no setup needed. Opening **CRM** in another sub-account switches you to that client. The session lasts one day; open **CRM** again after that. The admin area (**Clients**) still needs your CRM admin login. *(new 28 Nov 2026, on dev, not tested live yet)*

> **Status (28 Nov 2026):** this SOP describes the flow for **production** (`https://crm.forgeforward.io`). Production does not run this code yet. Do the one-time setup in Part 0 first. Two pieces are new (on dev since 28 Nov 2026) and not tested on a real phone yet: **Sign in with a code** and **Install the app**. Items marked *(not proven)* may still change.

---

## Part 0. One-time setup for production (Forge Forward dev, once, NOT per client)

Skip this part once it is done. Each line must be true before Part 1 works.

- [ ] The newest CRM code is promoted `develop` → `staging` → `main`, and all database migrations ran on production (`/admin/migrations` shows nothing pending). See `docs/release-migrations.md`.
- [ ] Vercel Production settings done ("Setup (Matt, once)" in `docs/release-migrations.md`), including `DATABASE_URL_UNPOOLED`.
- [ ] A CRM admin account exists on production, so you can open `https://crm.forgeforward.io/admin/clients`.
- [ ] The production HighLevel app: webhooks on (LocationCreate, LocationUpdate, UserCreate, UserUpdate, UserDelete) to `https://crm.forgeforward.io/api/integrations/webhooks`; the image scopes added; the **CRM** Custom Page points at `https://crm.forgeforward.io/embed`.
- [ ] The app is installed with **Select all sub-accounts** and **Auto-install on future sub-accounts** on, from the CRM's own install link (Clients page → **Connect sub-accounts**). **Never install from HighLevel's Marketplace page.**
- [ ] The production CRM menu address (`https://app.forgeforward.io/v2/location/{locationId}/custom-page-link/<id>`) is set in Vercel as `HIGHLEVEL_CRM_MENU_URL`. Without it, **Sign in with HighLevel** lands on HighLevel's home page instead of the client's CRM.
- [ ] No agency **Custom Menu Link** called "CRM" exists (only the app's own Custom Page).

---

## Part 1. Before you contact the client (you, about 5 minutes)

Do these first. If you send the link before Step 1.3, the owner's first sign-in is refused with "Your HighLevel user is not part of this business yet."

### 1.1 Check the CRM picked up the sub-account

1. Sign in to the CRM as a Forge Forward admin and open **Clients** (`https://crm.forgeforward.io/admin/clients`). This page is for Forge Forward only; clients never see it.
2. Find the client. **Status** must say **Connected**. A new sub-account connects by itself within about a minute.
3. Not in the list? Click **Check for new sub-accounts** (it shows "Checking..."), then reload the page.
4. Still not there? The app is not installed on that sub-account. Click **Connect sub-accounts** and make sure the sub-account is included.
5. Status says **Needs reconnect** or **Uninstalled**? Reconnect it the same way before you go on.

### 1.2 Check their data shows up

1. On the client's row, click **View client**. This opens the CRM as them, read-only, for 1 hour.
2. Check that **Leads**, **Pipeline** and **Calendar** show **their** data, and that the name, logo and colors are theirs (not the snapshot's or another client's).
3. Leads named "(Example) ..." are HighLevel sample contacts. Delete them in HighLevel.

### 1.3 Add the owner (and staff) in HighLevel

1. In the client's sub-account: **Settings → My Staff** (called **Team** in some versions) → add the person with their real email.
2. Business owner: role **Admin** (becomes **Owner** in the CRM). Office staff: role **User** (becomes **Office**).
3. HighLevel sends them an invite email to set their HighLevel password.
4. **One email = one CRM account across all clients.** If the owner's email is already used at another Forge Forward client, they cannot get in. Use another email for them.
5. After a few minutes, on **Clients** click **Users** on the client's row. The owner is listed with "Never signed in".

### 1.4 Copy their sign-in link

On the client's row, in the **Sign-in link** column, click **Copy**. It looks like `https://crm.forgeforward.io/sign-in?client=<their-name>`.

---

## Part 2. Send the owner this message

> Hi [name], your CRM is ready.
>
> 1. First accept the HighLevel invite email and choose your password (skip this if you already have a HighLevel login).
> 2. On your computer, open this link: [sign-in link]
> 3. Click **Sign in with HighLevel**, log in with your HighLevel email and password if it asks, then click **Continue**.
>
> We'll set it up on your phone together on our call, so it opens like an app with your logo.

---

## Part 3. Walk the owner through it (on a call)

### 3.1 Computer: sign in

1. They open the sign-in link and click **Sign in with HighLevel**.
2. HighLevel opens. They log in only if HighLevel asks.
3. The page says "Signing you in…", then jumps to the full-screen CRM: **Open your CRM** → **Continue**.
   - If the page does not jump by itself, they see **Open full screen**, **Open in a new tab** and **Use it here, inside HighLevel**. Tell them to click **Open full screen**.
4. They land on **Today**. That computer stays signed in for a year, and every use extends it.

### 3.2 Computer: add the CRM as an app

Do this from the full-screen CRM, while signed in (not inside HighLevel). In the CRM side menu, **Install the app** shows the steps for the device they are on. *(new, not proven)*

- **Google Chrome (Windows or Mac):** click the install icon at the right end of the address bar, then **Install**. No icon? Click **⋮ → Cast, save, and share → Install page as app…** → **Install**.
- **Microsoft Edge:** click **App available** in the address bar → **Install**.
- **Safari on Mac:** **File → Add to Dock** → **Add**. Do this after signing in: Safari copies the sign-in into the app only at that moment.

The CRM now opens from its own icon (taskbar, Dock or Start menu) with their logo.

### 3.3 Phone: sign in and add to the home screen

**Android (Chrome)**

1. On the phone, open the same sign-in link in **Chrome**, tap **Sign in with HighLevel**, log in if asked, tap **Continue**.
2. With the CRM open: **⋮ → Install app** (on some phones **Add to Home screen → Install**).
3. Tap the new icon. It opens their CRM, already signed in.

**iPhone or iPad (Safari)**

On iPhone, the home-screen app keeps its own sign-in, separate from Safari. So the owner signs in **once more inside the app**. The easiest way is a code from their computer.

1. On the iPhone, open the sign-in link in **Safari**, tap **Sign in with HighLevel**, log in if asked, tap **Continue**. (Signing in first gives the icon their name and logo.)
2. In Safari: tap **Share** (the square with the arrow; on iOS 26 it can sit behind **⋯** next to the address bar) → scroll down if needed → **Add to Home Screen** → keep **Open as Web App** on (if shown) → **Add**.
3. Tap the new icon. The app opens on the sign-in page, with **Sign in with a code** already open. *(new, not proven)*
4. On their **computer** (already signed in): CRM side menu → **Open on my phone or laptop**. Under the link it shows a code like `ABCD-EFGH`. *(new, not proven)*
5. In the iPhone app: type the code in **Code** (dash, spaces and lowercase are fine) → **Sign in with this code**.
6. The app shows "This code signs in [their email, partly hidden] at [their business]." Check it is them and their business, then tap **Continue**. (Wrong person? Tap **Use another code**.)
7. They land on **Today** inside the app. It stays signed in.

The code works once, for 5 minutes. If it expires, click **New link** in the same window on the computer: that makes a new code too. **Never ask the owner to read their code out to you**, and tell them never to share it: Forge Forward will never ask for it (the CRM says this too).

No computer at hand? They can sign in inside the app with an email and password instead, but only if they have a CRM password (see "Optional" below). **Sign in with HighLevel** inside the iPhone app does not work well: it leaves the app.

### 3.4 Confirm with the owner

- [ ] They see their own name, logo and colors.
- [ ] They see their own leads, pipeline and calendar.
- [ ] The app icon opens their CRM on the computer and the phone, without asking to sign in again.
- [ ] They know the other way in: the **CRM** item in their HighLevel left menu.

---

## Part 4. If something goes wrong

Every refusal screen has **Try again**. Fix the cause, then they tap it.

| What the owner sees | What to do |
|---|---|
| "You are signed in with an agency login…" | Agency logins get in to every client's CRM from the CRM menu, with full access, but only Forge Forward's own agency users. This login is not one: use a user of that sub-account. (To look at a client without changing anything, use **View client**.) |
| "Your HighLevel user is not part of this business yet…" | Add them in **Settings → My Staff** (Part 1.3). |
| Someone left Forge Forward | Remove them in HighLevel. They lose CRM access at their next sign-in (an open session can last up to 24 hours). To cut CRM access at once, ask Forge Forward dev to turn their CRM account off. |
| "This CRM is turned off for this business…" | On **Clients**, click **Turn on login** on their row. |
| "This business is not connected to the CRM yet…" | Redo Part 1.1 (Connect sub-accounts). |
| "Your access to this CRM is turned off…" | Turn the user back on under **Users** on their row. |
| "…your email is already linked to another CRM." | Their email is used at another client. Give them another email, or ask Forge Forward dev. |
| "We could not sign you in…" | Ask Forge Forward dev to check the logs. |
| "This link has expired or was already used…" | Start again from their sign-in link. |
| "That code did not work…" | Make a new code (**Open on my phone or laptop**) and type it within 5 minutes. |
| Sign-in button opens HighLevel's home page | Part 0: `HIGHLEVEL_CRM_MENU_URL` is not set. Meanwhile: open the business in HighLevel and click **CRM** in the left menu. |
| The app icon shows "CRM" on green instead of their logo | They added it before signing in, or their logo custom value is empty. Sign in, delete the icon, add it again. |
| The iPhone app asks to sign in | Normal the first time. Use a code (Part 3.3, steps 4–6). |
| "Too many tries. Wait a minute and try again." | Wait one minute, then type the code again (make a new one if 5 minutes have passed). |

**If they get signed out later** (after a year without use, or after **Sign out**): the sign-in page says "Sign in again with HighLevel. Use j•••@gmail.com." Forgot the password? They reset it on the HighLevel login screen. Inside HighLevel, a lost sign-in shows "Your sign-in ended." with **Sign in again**.

---

## Part 5. Final internal check (you, after the call)

- [ ] **Connection and data:** **Clients** shows **Connected**; **View client** shows their own data.
- [ ] **Users and roles:** owner is **Admin** and staff are **User** in My Staff; they appear under **Users**; the owner shows **Has signed in**.
- [ ] **Phone number:** the sub-account has a number and A2P is approved (**Settings → Phone Numbers**). The CRM cannot read A2P status, so note the date you checked.
- [ ] **Pipeline and calendars:** the expected pipeline stages exist. For the future "On my way" text, calendar names must be exactly one of `Job`, `Jobs`, `Estimate`, `Estimates`, `Schedule a Job`, `Request an Estimate`.
- [ ] **Email and calendar:** the owner's business email and any Google or Outlook calendar are connected in HighLevel, so **Inbox** and **Calendar** in the CRM show conversations and appointments.
- [ ] **CRM write features stay off** until Forge Forward dev tests and turns them on for this client: settings and logo updates, new lead creation, and **On my way** texts. Forge Forward dev uses the client id from **Copy id** on the Clients page.
- [ ] **No test messages** were sent to the client's real customers.
- [ ] Noted: onboarding date and the devices the owner signed in on.

---

## Optional: a CRM email and password

Only if an owner wants to sign in without HighLevel (for example inside the iPhone app with no computer at hand).

- **Clients → Users → Send sign-in email** on the person's row. The page always shows the link with **Copy link**, and says honestly if the email was not sent. The link works for 24 hours; only the newest one works.
- Emails only go out once Forge Forward dev has switched on email for production. Until then, send them the copied link yourself.
- Someone who has signed in before can use **Forgot password?** on the sign-in page.

---

## Checklist

**Before contacting the client**
- [ ] **Connected** on Clients (used **Check for new sub-accounts** if needed)
- [ ] **View client**: their own data, name, logo and colors
- [ ] Owner added as **Admin** (staff as **User**) with a real email not used at another client
- [ ] Owner listed under **Users**
- [ ] Sign-in link copied and message sent

**With the client**
- [ ] Signed in on the computer, landed on **Today**
- [ ] Installed on the computer (Chrome, Edge or Safari "Add to Dock")
- [ ] Signed in on the phone and added to the home screen
- [ ] iPhone: signed in inside the app with a code
- [ ] The icons open their CRM, with their logo

**After the call**
- [ ] Owner shows **Has signed in**
- [ ] Phone number and A2P confirmed (date noted)
- [ ] Pipeline stages and calendar names checked
- [ ] Email and calendar connected in HighLevel; Inbox and Calendar show data
- [ ] Write features left off
- [ ] Onboarding date and devices noted
