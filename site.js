// The header and footer every page shares, so their links cannot drift apart.
// Loaded right after the empty <header id="site-header"> (not deferred): the
// header is filled before the page below it is drawn.
(function () {
  var page = location.pathname.split('/').pop() || 'index.html';
  var home = page === 'index.html';
  var to = function (anchor) { return (home ? '' : 'index.html') + '#' + anchor; };
  // library.html is two pages: the sounds, and (at #recipes) the recipes, which belong to What works
  var recipes = page === 'library.html' && /^#recipe/.test (location.hash);
  var current = function (name) { return (recipes ? 'works.html' : page) === name ? ' aria-current="page"' : ''; };

  var header = document.getElementById('site-header');
  if (header) header.innerHTML =
    '<a class="brand" href="' + (home ? '#' : 'index.html') + '" aria-label="StageRig, ' + (home ? 'top of page' : 'home page') + '">' +
      '<img src="assets/img/wordmark.svg" alt="StageRig" width="140" height="30"></a>' +
    '<nav aria-label="Sections">' +
      '<a href="' + to ('stagerig') + '">StageRig</a>' +
      '<a href="' + to ('os') + '">StageRig OS</a>' +
      '<a href="' + to ('vstenv') + '">VST Environment</a>' +
      '<a href="works.html"' + current ('works.html') + '>What works</a>' +
      '<a href="library.html"' + current ('library.html') + '>Sounds</a>' +
      '<a class="nav-cta" href="' + to ('start') + '">Get started</a>' +
    '</nav>';

  function footer () {
    var foot = document.getElementById('site-footer');
    if (!foot) return;
    foot.innerHTML =
      '<img src="assets/img/wordmark.svg" alt="StageRig" width="117" height="25">' +
      '<nav aria-label="More on this site">' +
        '<span>More:</span>' +
        '<a href="works.html">Which Windows plugins work</a>' +
        '<a href="library.html">Sounds players share</a>' +
        '<a href="library.html#recipes">Recipes for Windows plugins</a>' +
        '<a href="layers.html">Why one plugin works and the next doesn\'t</a>' +
        '<a href="' + to ('about') + '">About</a>' +
        '<a href="' + to ('why') + '">Why Linux</a>' +
      '</nav>' +
      '<nav aria-label="Projects on GitHub">' +
        '<span>Source on GitHub:</span>' +
        '<a href="https://github.com/dguedry/stagerig">StageRig</a>' +
        '<a href="https://github.com/dguedry/stagerig-os">StageRig OS</a>' +
        '<a href="https://github.com/dguedry/vstenv">VST Environment</a>' +
        '<a href="https://github.com/dguedry/stagerig/discussions">Talk about StageRig</a>' +
        '<a href="https://github.com/dguedry/stagerig/issues">Report a problem</a>' +
      '</nav>' +
      '<p>Free software under the GPL-3.0. Ubuntu is a trademark of Canonical Ltd. Other product and plugin ' +
        'names belong to their makers, and none of these projects is affiliated with them. The sounds and ' +
        'recipes in the library are placed in the public domain (CC0) by the people who share them.</p>';
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', footer); else footer();
}) ();
