import React from 'react';
import ReactDOM from 'react-dom/client';
import AccountGate from './components/Accounts/AccountGate';
import './styles/index.css';
import './styles/workspace.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AccountGate />
  </React.StrictMode>
);
