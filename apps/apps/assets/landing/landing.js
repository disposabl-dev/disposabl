const mobile = navigator.userAgentData?.mobile ||
  /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
document.documentElement.toggleAttribute("data-disposabl-mobile", mobile);

const pickerSelector = '[data-testid="landing-subtitle"]';
const triggerSelector = '[data-testid="landing-apps"], [data-testid="landing-games"], [data-testid="landing-agents"]';
const panelSelector = '[data-testid="landing-platform-panel"]';

let openTrigger;
let closeTimer;

function panelFor(trigger) {
  return document.getElementById(trigger.getAttribute("aria-controls"));
}

function closePlatforms(restoreFocus = false) {
  clearTimeout(closeTimer);
  if (!openTrigger) return;
  panelFor(openTrigger)?.removeAttribute("data-open");
  openTrigger.setAttribute("aria-expanded", "false");
  if (restoreFocus) openTrigger.focus();
  openTrigger = undefined;
}

function showPlatforms(trigger) {
  closePlatforms();
  const panel = panelFor(trigger);
  if (!panel) return;
  openTrigger = trigger;
  trigger.setAttribute("aria-expanded", "true");
  panel.setAttribute("data-open", "");
  const parent = panel.parentElement.getBoundingClientRect();
  const button = trigger.getBoundingClientRect();
  const half = panel.getBoundingClientRect().width / 2;
  const center = Math.max(12 + half, Math.min(innerWidth - 12 - half, button.left + button.width / 2));
  panel.style.setProperty("--panel-left", `${center - parent.left}px`);
}

document.addEventListener("pointerover", (event) => {
  if (event.pointerType !== "mouse") return;
  const trigger = event.target.closest(triggerSelector);
  if (trigger && trigger !== openTrigger) showPlatforms(trigger);
  if (trigger || event.target.closest(panelSelector)) clearTimeout(closeTimer);
});

document.addEventListener("pointerout", (event) => {
  if (event.pointerType !== "mouse" || !openTrigger) return;
  const from = event.target.closest(`${triggerSelector}, ${panelSelector}`);
  if (!from || from.contains(event.relatedTarget)) return;
  clearTimeout(closeTimer);
  closeTimer = setTimeout(closePlatforms, 160);
});

document.addEventListener("click", (event) => {
  const trigger = event.target.closest(triggerSelector);
  if (trigger) {
    if (trigger !== openTrigger) showPlatforms(trigger);
    else if (event.pointerType !== "mouse") closePlatforms();
  } else if (!event.target.closest(pickerSelector)) {
    closePlatforms();
  }
});

document.addEventListener("focusin", (event) => {
  const trigger = event.target.closest(triggerSelector);
  if (trigger && trigger.matches(":focus-visible") && trigger !== openTrigger) showPlatforms(trigger);
  else if (!trigger && !event.target.closest(pickerSelector)) closePlatforms();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && openTrigger) closePlatforms(openTrigger === document.activeElement);
});
