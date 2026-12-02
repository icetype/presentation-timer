(function () {
  "use strict";
  const embedded = window.self !== window.top;
  if (embedded) document.documentElement.classList.add("embedded");
  document.querySelectorAll(".language-switch a").forEach((link) => {
    link.addEventListener("click", () => {
      const url = new URL(link.href);
      url.hash = window.location.hash;
      link.href = url.href;
    });
  });
  document.addEventListener("keydown", (event) => {
    if (embedded && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      window.parent.postMessage({ type: "presentation-timer:close-help" }, window.location.protocol === "file:" ? "*" : window.location.origin);
    }
  });
})();
