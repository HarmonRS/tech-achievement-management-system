import axios from 'axios';

const extractFilenameFromDisposition = (disposition, fallback) => {
  if (!disposition) return fallback;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match && utf8Match[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const plainMatch = disposition.match(/filename="?([^"]+)"?/i);
  if (plainMatch && plainMatch[1]) {
    return plainMatch[1];
  }
  return fallback;
};

/**
 * 通过 Authorization Bearer Header 安全下载文件（避免在 URL 中拼接 JWT）
 */
export const downloadWithAuth = async (url, fallbackFilename = 'download', params = undefined) => {
  const response = await axios.get(url, {
    params,
    responseType: 'blob'
  });

  const filename = extractFilenameFromDisposition(
    response.headers?.['content-disposition'],
    fallbackFilename
  );

  const blob = new Blob([response.data]);
  const objectUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => {
    window.URL.revokeObjectURL(objectUrl);
  }, 1000);
};
