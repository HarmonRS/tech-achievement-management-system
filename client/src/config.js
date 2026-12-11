const API_BASE_URL = process.env.NODE_ENV === 'production' 
    ? window.location.origin 
    : (process.env.REACT_APP_API_URL || 'http://localhost:5000');

export default API_BASE_URL;
