'use strict';
// Entry point for the packaged bundle, where the require.main check in main.js never matches.
require('./main').launch(require('electron'));
