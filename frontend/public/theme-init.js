// Applies the saved DARK / LITE theme and motion setting before the app renders, so there is no flash.
(function () {
  try {
    var root = document.documentElement;
    if (localStorage.getItem('hs-theme') === 'light') root.setAttribute('data-theme', 'light');
    if (localStorage.getItem('hs-reduce-motion') === '1') root.setAttribute('data-reduce-motion', '1');
  } catch (e) { /* storage blocked: keep the dark default */ }
})();
