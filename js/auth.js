import { supabase } from "./supabase.js";

const byId = (id) => document.getElementById(id);
const notice = byId("notice");

function showNotice(message, type = "error") {
  if (!notice) return;
  notice.textContent = message;
  notice.className = `notice show ${type}`;
}
function setBusy(form, busy, label = "Please wait...") {
  const button = form?.querySelector('button[type="submit"]');
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.textContent;
    button.textContent = label;
  } else {
    button.textContent = button.dataset.originalText || "Submit";
  }
  button.disabled = busy;
}
const ZYNK_PUBLIC_URL = "https://zynk-gray.vercel.app";

function getAppUrl(path) {
  return new URL(path, window.location.origin).toString();
}

// Auth emails must return to the deployed app, not whichever local port
// happened to be used when the account was created or recovery was requested.
function getAuthRedirectUrl(path) {
  return new URL(path, ZYNK_PUBLIC_URL).toString();
}

const registerForm = byId("register-form");
if (registerForm) {
  registerForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    showNotice("");
    const form = event.currentTarget;
    const displayName = byId("display-name").value.trim();
    const username = byId("username").value.trim().toLowerCase();
    const email = byId("email").value.trim();
    const password = byId("password").value;
    const confirmPassword = byId("confirm-password").value;

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      showNotice("Username must be 3–20 characters and use only letters, numbers or underscores.");
      return;
    }
    if (password.length < 8) {
      showNotice("Please use a password with at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      showNotice("The passwords do not match.");
      return;
    }

    setBusy(form, true, "Creating account...");
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { username, display_name: displayName },
        emailRedirectTo: getAuthRedirectUrl("/pages/thank-you.html")
      }
    });
    setBusy(form, false);

    if (error) {
      showNotice(error.message);
      return;
    }
    if (data.session) {
      window.location.href = getAppUrl("/pages/chat.html");
    } else {
      showNotice("Account created! Check your email for the confirmation link, then log in.", "success");
      form.reset();
    }
  });
}

const loginForm = byId("login-form");
if (loginForm) {
  loginForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    showNotice("");
    const form = event.currentTarget;
    setBusy(form, true, "Logging in...");
    const { data, error } = await supabase.auth.signInWithPassword({
      email: byId("email").value.trim(),
      password: byId("password").value
    });
    setBusy(form, false);
    if (error) {
      showNotice(error.message);
      return;
    }
    if (data.session) window.location.href = getAppUrl("/pages/chat.html");
  });
}

const googleLoginButton = byId("google-login");
if (googleLoginButton) {
  googleLoginButton.addEventListener("click", async () => {
    showNotice("");
    googleLoginButton.disabled = true;
    googleLoginButton.textContent = "Connecting to Google...";
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: getAuthRedirectUrl("/pages/chat.html"),
        queryParams: { access_type: "offline", prompt: "select_account" }
      }
    });
    if (error) {
      showNotice(error.message);
      googleLoginButton.disabled = false;
      googleLoginButton.innerHTML = '<span aria-hidden="true">G</span> Continue with Google';
    }
  });
}

const resetForm = byId("reset-form");
if (resetForm) {
  resetForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    showNotice("");
    const form = event.currentTarget;
    setBusy(form, true, "Sending link...");
    const { error } = await supabase.auth.resetPasswordForEmail(
      byId("email").value.trim(),
      { redirectTo: getAuthRedirectUrl("/pages/reset-password.html") }
    );
    setBusy(form, false);
    if (error) showNotice(error.message);
    else showNotice("If an account exists for that email, a password reset link will be sent.", "success");
  });
}

const updatePasswordForm = byId("update-password-form");
if (updatePasswordForm) {
  updatePasswordForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    showNotice("");
    const form = event.currentTarget;
    const password = byId("password").value;
    if (password.length < 8) {
      showNotice("Please use a password with at least 8 characters.");
      return;
    }
    if (password !== byId("confirm-password").value) {
      showNotice("The passwords do not match.");
      return;
    }
    setBusy(form, true, "Updating...");
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(form, false);
    if (error) showNotice(error.message);
    else {
      showNotice("Password updated successfully. You can now log in with your new password.", "success");
      form.reset();
    }
  });
}

const logoutButton = byId("logout-button");
if (logoutButton) {
  logoutButton.addEventListener("click", async () => {
    logoutButton.disabled = true;
    const { error } = await supabase.auth.signOut();
    if (error) {
      showNotice(error.message);
      logoutButton.disabled = false;
    } else {
      window.location.href = getAppUrl("/pages/login.html");
    }
  });
}

const protectedPage = document.body.dataset.protected === "true";
if (protectedPage) {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session) {
    window.location.replace(getAppUrl("/pages/login.html"));
  } else {
    const emailElement = byId("user-email");
    if (emailElement) emailElement.textContent = session.user.email || "ZYNK member";
  }
}

supabase.auth.onAuthStateChange((event, session) => {
  if (event === "PASSWORD_RECOVERY" && !window.location.pathname.endsWith("reset-password.html")) {
    window.location.href = getAppUrl("/pages/reset-password.html");
  }
});
