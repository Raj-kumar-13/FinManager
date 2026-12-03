// Apply the saved theme before first paint (no flash). External file so the CSP can forbid inline scripts.
(function () {
  try {
    var t = localStorage.getItem("fm.theme") || "dark";
    if (t === "system") t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    if (localStorage.getItem("fm.privacy") === "1") document.documentElement.classList.add("privacy");
  } catch (e) {}
})();
