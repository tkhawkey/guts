# Gut Log: setup (about 30–45 minutes, once)

Supabase holds all the data and photos (private). GitHub Pages only serves the app's code (public,
containing nothing personal).

## Part A: Supabase

### A1. Create the database
1. In Supabase, create a **new project** just for this (e.g. "gut-log"). Pick a region near you.
   Save the database password somewhere safe; the app doesn't need it.
2. Go to **SQL Editor → New query**. Paste the whole of `supabase/schema.sql` and click **Run**.
   It should say "Success. No rows returned".

### A2. Say who's allowed in
In a **new** SQL query (don't save these into any file), run this with your two real emails:

```sql
insert into public.family_members (email) values
  ('you@example.com'),
  ('partner@example.com');
```

Only these two emails can read or write anything, even if someone else somehow gets an account.

### A3. Accounts
1. **Authentication → Sign In / Providers**: turn **off** "Allow new users to sign up".
   Leave the **Email** provider itself switched on.
2. **Authentication → Users → Add user → Create new user**. Do this twice, using the same two emails,
   with **Auto Confirm User** ticked. Each of you should type your own password.

### A4. Copy two values for the app
In **Project Settings → API** (may be called **Data API** / **API Keys**), copy:
- the **Project URL** (`https://xxxx.supabase.co`)
- the **publishable** key (`sb_publishable_…`), called **anon public** on older projects

Paste both into `config.js`:

```js
window.GUTLOG_CONFIG = {
  supabaseUrl: 'https://xxxx.supabase.co',
  supabaseKey: 'sb_publishable_...'
};
```

**Never** use the `service_role` / **secret** key; it bypasses all the protections. The publishable key
is designed to sit in public web pages. The protection comes from the sign-in plus the family-only rules.

## Part B: GitHub Pages

### B1. Create the repository
1. On github.com: **+ → New repository**.
2. Name it something neutral, e.g. `daily-log` (it will appear in the web address).
3. Set it to **Public**. Free GitHub accounts only offer Pages for public repos. Only code goes in the repo;
   no data, emails or photos.
4. Click **Create repository**.

### B2. Upload the files
1. On the new repo's page click **uploading an existing file**.
2. Open the `gut-log` folder on your PC, select **everything inside it** (`index.html`, `app.js`,
   `config.js`, `styles.css`, `sw.js`, `manifest.webmanifest`, and the `icons` and `supabase` folders) and drag it all
   onto the page. Make sure `index.html` sits at the top level of the repo, not inside a `gut-log` folder.
3. Click **Commit changes**.

### B3. Switch on Pages
1. In the repo, go to **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to "Deploy from a branch", **Branch** to `main`, folder `/ (root)`, then **Save**.
3. After a minute or two the page shows your address, e.g. `https://yourname.github.io/daily-log/`.

### Updating later
Upload the changed file(s) the same way. They overwrite the old ones. Pages republishes within a
minute or two. The app checks for updates each time it opens.

## Part C: On each Android phone

1. Open the address in **Chrome** and sign in.
2. Pick your name (Dad / Mum).
3. Chrome menu **⋮ → Add to home screen → Install**. It now opens like an app.
4. Quick test: log something on one phone and check it appears on the other.

## Part D: Reminders

Create two repeating events in a **shared Google Calendar** with notifications, e.g.:
- **08:00** "Gut Log: wake time + breakfast"
- **19:30** "Gut Log: evening review"

## Day-to-day

- Tap a button and fill in what you can, then **Save**. Use **−15m / −1h** when you're logging late.
- Tap any entry in the day list to edit or delete it.
- No signal? Entries are kept on the phone and sync automatically later (the badge shows "⏳ N to sync").
- **📊** shows the last 14 days at a glance.
- **⚙️ → Background for the AI**: write his history once. It goes into every export.
- **⚙️ → Download data pack**: a zip with everything, ready to give to an AI.

## Good to know

- Free Supabase projects **pause after about a week with no use**. Daily logging keeps it awake.
  When the study ends, export the data pack and keep it somewhere safe.
- Photos are compressed to roughly 100–300 KB, so the free 1 GB of storage is plenty.
- With `config.js` left empty, the app runs in **demo mode**, with data kept on that device only.
