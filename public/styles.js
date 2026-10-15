// Activate the preloaded stylesheet after parsing, without an inline event handler.
// This also works when the preload has already finished before this script runs.
const stylesheet = document.getElementById('deferred-styles');
if (stylesheet) stylesheet.rel = 'stylesheet';
