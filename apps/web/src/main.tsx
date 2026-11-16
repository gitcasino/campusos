import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import campusFavicon from '../../../assets/campusos_favicon.png';

const faviconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
if (faviconLink) {
  faviconLink.href = campusFavicon;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
