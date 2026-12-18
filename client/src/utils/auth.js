export const getStoredToken = () => {
  try {
    return localStorage.getItem('token') || '';
  } catch {
    return '';
  }
};

export const getStoredUser = () => {
  try {
    const raw = localStorage.getItem('user');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.id) {
      return null;
    }
    return parsed;
  } catch {
    localStorage.removeItem('user');
    return null;
  }
};

export const clearAuthStorage = () => {
  localStorage.removeItem('token');
  localStorage.removeItem('user');
};

export const getDefaultHomeRoute = (role) => {
  if (role === 'maintainer') {
    return '/notifications';
  }
  return '/dashboard';
};
