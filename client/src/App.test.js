import { getDefaultHomeRoute, getStoredUser, clearAuthStorage } from './utils/auth';

describe('auth utils', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('routes maintainer to notifications and others to dashboard', () => {
    expect(getDefaultHomeRoute('maintainer')).toBe('/notifications');
    expect(getDefaultHomeRoute('super_admin')).toBe('/dashboard');
    expect(getDefaultHomeRoute('user')).toBe('/dashboard');
  });

  test('handles corrupted user JSON safely without throwing', () => {
    localStorage.setItem('user', '{broken-json');
    expect(getStoredUser()).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
  });

  test('clears auth storage cleanly', () => {
    localStorage.setItem('token', 'abc');
    localStorage.setItem('user', JSON.stringify({ id: 1, role: 'user' }));
    clearAuthStorage();
    expect(localStorage.getItem('token')).toBeNull();
    expect(localStorage.getItem('user')).toBeNull();
  });
});
