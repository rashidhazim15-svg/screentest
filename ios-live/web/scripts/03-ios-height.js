/* Installed-iOS height report — extracted verbatim (r102 split). */

/* Installed iOS app only: report the real screen height so the full-screen
   layers (#chatBox, #chatSettings, #devPanel, #imgViewer) can never stop
   short of the bottom edge. On iOS the layout viewport of a home-screen app
   can come back smaller than the physical screen by the status-bar inset,
   which is exactly what leaves a strip of the page colour under the chat.
   --app-h only drives the height of those layers; nothing else depends on it. */
(function syncAppHeight(){
  try {
    const iosStandalone = navigator.standalone === true;
    const standalone = iosStandalone ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    if (!standalone) return;
    const apply = () => {
      const ih = window.innerHeight || 0;
      /* iOS home-screen apps report a dvh ~47pt shorter than the real screen,
         so the physical screen height is the safe backstop there. Android
         (Chrome / Xiaomi) reports the true web-view height, and screen.height
         includes the system bars — using it there would push the bottom
         island under the navigation bar. */
      const h = iosStandalone
        ? Math.max(ih, window.screen ? window.screen.height : 0)
        : ih;
      if (h > 0) document.documentElement.style.setProperty('--app-h', Math.round(h) + 'px');
    };
    apply();
    window.addEventListener('pageshow', apply);
    window.addEventListener('orientationchange', apply);
    window.addEventListener('resize', apply, { passive: true });
  } catch (e) {}
})();
