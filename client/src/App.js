import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { ConfigProvider, Spin } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import Layout from './components/MainLayout';
import { getStoredToken, getStoredUser, getDefaultHomeRoute } from './utils/auth';

// 懒加载页面组件
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const UploadPage = lazy(() => import('./pages/Upload'));
const Audit = lazy(() => import('./pages/Audit'));
const UserManagement = lazy(() => import('./pages/UserManagement'));
const Statistics = lazy(() => import('./pages/Statistics'));
const DictionaryManagement = lazy(() => import('./pages/DictionaryManagement'));
const DataValidation = lazy(() => import('./pages/DataValidation'));
const SystemLogs = lazy(() => import('./pages/SystemLogs'));
const Notifications = lazy(() => import('./pages/Notifications'));

// 加载中组件（AntD 6 fullscreen/nested Spin 规范）
const PageLoading = () => (
  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh' }}>
    <Spin size="large" />
  </div>
);

const RequireAuth = ({ children }) => {
  const token = getStoredToken();
  const user = getStoredUser();
  if (!token || !user) {
    return <Navigate to="/login" replace />;
  }
  return children;
};

const RequireRole = ({ allowedRoles, deniedRoles, children }) => {
  const user = getStoredUser();
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={getDefaultHomeRoute(user.role)} replace />;
  }
  if (deniedRoles && deniedRoles.includes(user.role)) {
    return <Navigate to={getDefaultHomeRoute(user.role)} replace />;
  }
  return children;
};

const RoleDefaultRedirect = () => {
  const user = getStoredUser();
  return <Navigate to={getDefaultHomeRoute(user?.role)} replace />;
};

function App() {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: '#1677ff',
          borderRadius: 6,
        },
        components: {
          Layout: {
            headerBg: '#ffffff',
            siderBg: '#001529',
          },
        },
      }}
    >
      <Router>
        <Suspense fallback={<PageLoading />}>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route
              path="/"
              element={
                <RequireAuth>
                  <Layout />
                </RequireAuth>
              }
            >
              <Route index element={<RoleDefaultRedirect />} />
              <Route
                path="dashboard"
                element={
                  <RequireRole deniedRoles={['maintainer']}>
                    <Dashboard />
                  </RequireRole>
                }
              />
              <Route path="notifications" element={<Notifications />} />
              <Route
                path="upload"
                element={
                  <RequireRole deniedRoles={['maintainer']}>
                    <UploadPage />
                  </RequireRole>
                }
              />
              <Route
                path="audit"
                element={
                  <RequireRole allowedRoles={['admin', 'super_admin']}>
                    <Audit />
                  </RequireRole>
                }
              />
              <Route
                path="users"
                element={
                  <RequireRole allowedRoles={['super_admin', 'maintainer']}>
                    <UserManagement />
                  </RequireRole>
                }
              />
              <Route
                path="dictionaries"
                element={
                  <RequireRole allowedRoles={['super_admin', 'maintainer']}>
                    <DictionaryManagement />
                  </RequireRole>
                }
              />
              <Route
                path="statistics"
                element={
                  <RequireRole deniedRoles={['maintainer']}>
                    <Statistics />
                  </RequireRole>
                }
              />
              <Route
                path="validation"
                element={
                  <RequireRole allowedRoles={['super_admin']}>
                    <DataValidation />
                  </RequireRole>
                }
              />
              <Route
                path="logs"
                element={
                  <RequireRole allowedRoles={['super_admin', 'maintainer']}>
                    <SystemLogs />
                  </RequireRole>
                }
              />
            </Route>
            <Route path="*" element={<RoleDefaultRedirect />} />
          </Routes>
        </Suspense>
      </Router>
    </ConfigProvider>
  );
}

export default App;
