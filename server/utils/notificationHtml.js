const sanitizeHtml = require('sanitize-html');

const colors = [
    /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i,
    /^rgba?\(\s*\d{1,3}%?\s*,\s*\d{1,3}%?\s*,\s*\d{1,3}%?(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i,
    /^[a-z]+$/i
];

function sanitizeNotificationHtml(html = '') {
    return sanitizeHtml(String(html), {
        allowedTags: [
            'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'strong', 'b', 'em', 'i', 'u', 's',
            'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'table', 'thead', 'tbody', 'tr',
            'th', 'td', 'a', 'img', 'span', 'div'
        ],
        allowedAttributes: {
            a: ['href', 'target', 'rel'],
            img: ['src', 'alt', 'width', 'height'],
            span: ['style'], div: ['style'], p: ['style']
        },
        allowedStyles: {
            '*': {
                'text-align': [/^(left|center|right|justify)$/],
                color: colors,
                'background-color': colors,
                'font-size': [/^\d{1,3}(?:\.\d+)?(?:px|pt|em|rem|%)$/i]
            }
        },
        allowedSchemes: ['http', 'https', 'mailto', 'tel'],
        allowedSchemesByTag: { img: ['http', 'https'] },
        allowProtocolRelative: false,
        nonTextTags: ['script', 'style', 'textarea', 'option', 'iframe'],
        transformTags: {
            a(tagName, attribs) {
                if (attribs.target === '_blank') attribs.rel = 'noopener noreferrer';
                return { tagName, attribs };
            }
        }
    });
}

module.exports = { sanitizeNotificationHtml };
