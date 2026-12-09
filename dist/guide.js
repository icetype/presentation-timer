(function () {
  "use strict";
  const embedded = window.self !== window.top;
  if (embedded) document.documentElement.classList.add("embedded");
  function revealFragment(hash = window.location.hash, scroll = true) {
    let id;
    try { id = decodeURIComponent(hash.slice(1)); } catch (_) { return false; }
    const target = id && document.getElementById(id);
    if (!target) return false;
    for (let ancestor = target; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.tagName === "DETAILS") ancestor.open = true;
    }
    if (scroll) target.scrollIntoView({ block: "start" });
    return true;
  }
  // Reveal nested help before the browser follows an anchor, including a
  // second click on the current hash after the reader closes its details.
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener("click", () => revealFragment(link.hash, false));
  });
  window.addEventListener("hashchange", () => revealFragment());
  revealFragment();
  window.addEventListener("message", (event) => {
    const request = event.data;
    if (!embedded || event.source !== window.parent || event.origin !== window.location.origin
        || request?.type !== "presentation-timer:show-help-section" || !Number.isSafeInteger(request.requestId)
        || typeof request.hash !== "string" || !request.hash.startsWith("#")) return;
    // Explicitly reveal even the current hash after the containing dialog
    // reopens, including any details the reader collapsed on the last visit.
    if (!revealFragment(request.hash)) return;
    if (window.location.hash !== request.hash) window.location.hash = request.hash;
    window.parent.postMessage({ type: "presentation-timer:help-section-shown", requestId: request.requestId },
      window.location.protocol === "file:" ? "*" : window.location.origin);
  });

  // Closed details stay hidden by the browser even when their children have
  // display:block in print CSS. Restore the reader's choices after printing.
  let printDetails = null;
  window.addEventListener("beforeprint", () => {
    if (printDetails) return;
    printDetails = [...document.querySelectorAll("details:not([open])")];
    printDetails.forEach((details) => { details.open = true; });
  });
  window.addEventListener("afterprint", () => {
    printDetails?.forEach((details) => { details.open = false; });
    printDetails = null;
  });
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
