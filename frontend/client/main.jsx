import React from 'react';
import ReactDOM from 'react-dom/client';
import './client.css';
import { applyTheme, getTheme } from './lib/theme.js';
import App from './App.jsx';

applyTheme(getTheme());
ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
