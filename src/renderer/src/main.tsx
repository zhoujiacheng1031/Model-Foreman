import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import './styles.css'
import './focus-workspace.css'
import './themes.css'
import './command-workspace.css'
import './run-inspector.css'
import './unified-workspace.css'
import './workspace-context.css'

// Layout hint only; window actions remain native and are never exposed to page code.
document.documentElement.dataset.windowPlatform = navigator.platform.startsWith('Mac') ? 'darwin' : 'native'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>
)

import './ide-workspace.css'

import './conversation-shell.css'

import './settings-page.css'
import './workspace-pages.css'
import './interaction.css'
import './task-document.css'

import './desktop-layout.css'
import './window-chrome.css'

import './repository-graph.css'
