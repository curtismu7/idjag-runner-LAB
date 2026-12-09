import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './standalone-ui.css';
import './top-menu/top-menu.css';
import './components/JsonPane.css';
import './components/VerifyMark.css';
import './agent-run/console.css';
import './agent-run/consumer.css';
import './agent-run/agent-run.css';
import './evidence/evidence.css';
import './diagram-kit/diagram-kit.css';
import './run-observability/run-observability.css';
import './app.css';

createRoot(document.getElementById('root')).render(React.createElement(App));
