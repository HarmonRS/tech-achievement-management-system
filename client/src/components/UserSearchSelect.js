import React, { useState, useMemo, useEffect } from 'react';
import { Select, Spin, message, Form } from 'antd';
import axios from 'axios';
import debounce from 'lodash/debounce';
import API_BASE_URL from '../config';

const { Option } = Select;

const getUserKey = (rawValue) => {
  if (!rawValue) return '';
  try {
    const user = typeof rawValue === 'string' ? JSON.parse(rawValue) : rawValue;
    const name = String(user?.real_name || '').trim();
    const phone = String(user?.phone || '').trim();
    return name && phone ? `${name}\u0000${phone}` : '';
  } catch {
    return '';
  }
};

const UserSearchSelect = ({ value, onChange, placeholder, style, leaderOnly = false }) => {
  const [fetching, setFetching] = useState(false);
  const [options, setOptions] = useState([]);
  const watchedContributors = Form.useWatch('contributors');

  const excludedKeys = useMemo(() => {
    const keys = new Set();
    const ownKey = getUserKey(value);
    (watchedContributors || []).forEach((item) => {
      const key = getUserKey(item?.user);
      if (key && key !== ownKey) keys.add(key);
    });
    return keys;
  }, [watchedContributors, value]);

  // 编辑时已有选中人员不在搜索结果里，单独生成一个选项用于回显姓名
  const currentOption = useMemo(() => {
    if (!value) return null;
    try {
      const user = typeof value === 'string' ? JSON.parse(value) : value;
      if (!user || !user.real_name) return null;
      const phone = user.phone ? ` (${user.phone})` : '';
      const department = user.department ? ` - ${user.department}` : '';
      return {
        label: `${user.real_name}${phone}${department}`,
        value: typeof value === 'string' ? value : JSON.stringify(user),
        key: user.phone || String(user.id || 'current')
      };
    } catch (e) {
      return null;
    }
  }, [value]);

  const fetchUser = useMemo(
    () => debounce(async (search) => {
      if (!search || search.trim() === '') return;
      setFetching(true);
      try {
        const token = localStorage.getItem('token');
        if (!token) {
          message.error('登录已过期，请重新登录');
          return;
        }
        const params = { keyword: search };
        if (leaderOnly) {
          params.leaderOnly = 'true';
        }
        const response = await axios.get(`${API_BASE_URL}/api/users/search`, {
          params,
          headers: { Authorization: `Bearer ${token}` }
        });
        setOptions(response.data
          .filter(user => !excludedKeys.has(getUserKey(user)))
          .map(user => ({
            label: `${user.real_name} (${user.phone}) - ${user.department}`,
            value: JSON.stringify(user),
            key: user.phone
          })));
      } catch (error) {
        console.error('搜索用户失败', error);
        if (error.code === 'ERR_NETWORK') {
          message.error('无法连接到后端服务器，请检查后端是否启动（端口5000）');
        }
      } finally {
        setFetching(false);
      }
    }, 500),
    [leaderOnly, excludedKeys]
  );

  useEffect(() => {
    return () => {
      fetchUser.cancel();
    };
  }, [fetchUser]);

  const handleChange = (nextValue, option) => {
    const key = getUserKey(nextValue);
    if (key && excludedKeys.has(key)) {
      message.warning('该人员已在完成人列表中选择，不能重复添加');
      return;
    }
    if (onChange) onChange(nextValue, option);
  };

  return (
    <Select
      showSearch
      value={value}
      placeholder={placeholder}
      onSearch={fetchUser}
      onChange={handleChange}
      filterOption={false}
      notFoundContent={fetching ? <Spin size='small' /> : '暂无可选人员'}
      style={style}
    >
      {currentOption && !options.some(opt => opt.value === currentOption.value) && (
        <Option key={`current-${currentOption.key}`} value={currentOption.value}>{currentOption.label}</Option>
      )}
      {options
        .filter(opt => !excludedKeys.has(getUserKey(opt.value)))
        .map(opt => (
          <Option key={opt.key} value={opt.value}>{opt.label}</Option>
        ))}
    </Select>
  );
};

export default UserSearchSelect;
