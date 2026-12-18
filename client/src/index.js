import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';
import reportWebVitals from './reportWebVitals';
import axios from 'axios';
import { message } from 'antd';
import { clearAuthStorage, getStoredToken } from './utils/auth';

// 全局请求拦截器：统一附加 Authorization Bearer Token
axios.interceptors.request.use(
  (config) => {
    const token = getStoredToken();
    if (token) {
      config.headers = config.headers || {};
      if (!config.headers.Authorization) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// 全局响应拦截器：去重处理 401 Token 过期/失效
let isRedirectingToLogin = false;
axios.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response && error.response.status === 401) {
      const requestUrl = error.config?.url || '';
      const isAuthEndpoint = requestUrl.includes('/api/auth/login');
      if (!isAuthEndpoint) {
        clearAuthStorage();
        if (!window.location.pathname.includes('/login') && !isRedirectingToLogin) {
          isRedirectingToLogin = true;
          message.warning(error.response?.data?.message || '登录已过期，请重新登录');
          setTimeout(() => {
            window.location.href = '/login';
          }, 300);
        }
      }
    }
    return Promise.reject(error);
  }
);

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <App />
);

reportWebVitals();
