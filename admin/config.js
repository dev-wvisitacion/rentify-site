// Rentify admin: the Supabase project the page talks to. Both values are public (they're inside the
// app too); every admin function checks on the server that the person signed in is an admin.
// Fill them in from Supabase: Project Settings > API (Project URL and the anon / publishable key).
// Left empty, the page asks for them once and remembers them in that browser.
window.RENTIFY_ADMIN_CONFIG = {
  url: '',
  key: '',
};
