/**
 * Inline (pre-hydration) capture of `beforeinstallprompt`, rendered in the root
 * layout <head>. Plain module (no "use client") so the server layout can import
 * the string. Read via useInstallPrompt() in ./install-prompt.
 */
export const INSTALL_CHANGE_EVENT = "hermes:installprompt";

export const INSTALL_CAPTURE_SCRIPT = `(function(){var n=function(){window.dispatchEvent(new Event("${INSTALL_CHANGE_EVENT}"))};window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__hermesBip=e;n()});window.addEventListener("appinstalled",function(){window.__hermesBip=null;window.__hermesInstalled=true;n()})})();`;
