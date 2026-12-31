(function () {
  try {
    var stored = localStorage.getItem("inkwell:theme");
    var dark =
      stored === "dark" ||
      (stored !== "light" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    var theme = dark ? "dark" : "light";
    var root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    root.style.background = theme === "dark" ? "#1c1e2b" : "#f2f3f7";
  } catch (e) {}
})();
