const ALLOWED_ROLES = new Set(['super_admin', 'admin', 'user', 'maintainer', 'senior_user', 'intermediate_user']);
const DEPARTMENT_ROLES = new Set(['admin', 'user', 'intermediate_user', 'senior_user']);
const MIN_PASSWORD_LENGTH = 6;

function validPassword(password) {
    return typeof password === 'string' && password.trim().length > 0 && password.length >= MIN_PASSWORD_LENGTH;
}

function validateId(req, res, next, value) {
    if (!/^[1-9]\d*$/.test(value) || Number(value) > 2147483647) {
        return res.status(400).json({ message: '无效的 ID' });
    }
    next();
}

function pagination(query, defaultLimit, maxLimit) {
    const integer = (value, fallback) => {
        const n = Number(value);
        return typeof value === 'string' && /^-?\d+$/.test(value) && Number.isSafeInteger(n) ? n : fallback;
    };
    const limit = Math.max(1, Math.min(maxLimit, integer(query.limit, defaultLimit)));
    const page = Math.max(1, Math.min(Math.floor(Number.MAX_SAFE_INTEGER / limit), integer(query.page, 1)));
    return { page, limit, offset: (page - 1) * limit };
}

module.exports = { ALLOWED_ROLES, DEPARTMENT_ROLES, validPassword, validateId, pagination };
