import React from 'react';
import { Descriptions, Tag, Space, Divider, Table, Button, message } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import API_BASE_URL from '../config';
import { downloadWithAuth } from '../utils/download';
import {
  achievementTypes,
  fieldLabels,
  nameLabels,
  dateLabels
} from '../constants/achievements';

const AchievementFormRenderer = ({ data, containerId = 'achievement-detail-content' }) => {
  if (!data) return null;

  const contributorColumns = [
    {
      title: '排名',
      dataIndex: 'ranking',
      key: 'ranking',
      render: (ranking) => ranking || '-'
    },
    { title: '姓名', dataIndex: 'name', key: 'name' },
    { title: '手机号', dataIndex: 'phone', key: 'phone' },
    {
      title: '角色',
      dataIndex: 'role',
      key: 'role',
      render: (role, record) => (
        <Space>
          {role || (record.isMain ? '主要完成人' : '完成人')}
          {record.isMain && <Tag color="blue">主要</Tag>}
        </Space>
      )
    }
  ];

  const getTypeName = (typeKey) => {
    const type = achievementTypes.find(t => t.key === typeKey);
    return type ? type.label : typeKey;
  };

  // 详情值统一转成可读文本（日期类字段显示为 YYYY-MM-DD）
  const formatDetailValue = (value) => {
    if (value === null || value === undefined || value === '') return '无';
    if (value instanceof Date) {
      const mm = String(value.getMonth() + 1).padStart(2, '0');
      const dd = String(value.getDate()).padStart(2, '0');
      return `${value.getFullYear()}-${mm}-${dd}`;
    }
    // 兼容旧接口返回的 UTC 时间串（如 2023-08-03T16:00:00.000Z 实际是本地 8 月 4 日）
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) {
        const mm = String(date.getMonth() + 1).padStart(2, '0');
        const dd = String(date.getDate()).padStart(2, '0');
        return `${date.getFullYear()}-${mm}-${dd}`;
      }
    }
    return value.toString();
  };

  return (
    <div id={containerId}>
      <Descriptions title="基础信息" bordered column={2}>
        <Descriptions.Item label={nameLabels[data.type] || '成果名称'} span={2}>{data.name}</Descriptions.Item>
        <Descriptions.Item label="归属部门" span={2}>
          <Space size={[0, 4]} wrap>
            {(data.assigned_departments || []).map(dept => (
              <Tag color="blue" key={dept}>{dept}</Tag>
            ))}
          </Space>
        </Descriptions.Item>
        <Descriptions.Item label={dateLabels[data.type] || '成果时间'}>
          {data.achievement_date
            ? (data.type === 'forest_seed'
              ? String(new Date(data.achievement_date).getFullYear())
              : new Date(data.achievement_date).toLocaleDateString())
            : '无'}
        </Descriptions.Item>
        <Descriptions.Item label="类型">{getTypeName(data.type)}</Descriptions.Item>
        <Descriptions.Item label="状态">
          <Tag color={data.status === 'approved' ? 'green' : data.status === 'rejected' ? 'red' : 'gold'}>
            {data.status === 'approved' ? '已通过' : data.status === 'rejected' ? '已驳回' : '待审核'}
          </Tag>
        </Descriptions.Item>
        <Descriptions.Item label="提交时间">{new Date(data.created_at).toLocaleString()}</Descriptions.Item>
        <Descriptions.Item label="审核意见">{data.audit_comment || '无'}</Descriptions.Item>
        <Descriptions.Item label="备注" span={2}>{data.remarks || '无'}</Descriptions.Item>
        <Descriptions.Item label="附件列表" span={2}>
          {data.attachments && data.attachments.length > 0 ? (
            <Space orientation="vertical">
              {data.attachments.map(file => (
                <Button
                  key={file.id}
                  type="link"
                  icon={<DownloadOutlined />}
                  style={{ padding: 0, height: 'auto' }}
                  onClick={async () => {
                    try {
                      await downloadWithAuth(
                        `${API_BASE_URL}/api/achievements/attachments/${file.id}/download`,
                        file.file_name
                      );
                    } catch (err) {
                      message.error('附件下载失败');
                    }
                  }}
                >
                  {file.file_name}
                </Button>
              ))}
            </Space>
          ) : '无'}
        </Descriptions.Item>
      </Descriptions>

      {(data.audit_history || []).length > 0 && (
        <>
          <Divider orientation="center" style={{ fontWeight: 'bold', fontSize: '16px', margin: '24px 0', color: '#1890ff' }}>审核记录</Divider>
          <Table
            dataSource={data.audit_history}
            pagination={false}
            size="small"
            rowKey="id"
            columns={[
              {
                title: '时间',
                dataIndex: 'created_at',
                width: 180,
                render: (value) => (value ? new Date(value).toLocaleString() : '-')
              },
              {
                title: '动作',
                dataIndex: 'action',
                width: 100,
                render: (action) => {
                  const actionMap = {
                    approved: { color: 'green', text: '审核通过' },
                    rejected: { color: 'red', text: '驳回' },
                    resubmitted: { color: 'gold', text: '重新提交' },
                    pending: { color: 'gold', text: '退回待审核' }
                  };
                  const meta = actionMap[action] || { color: 'default', text: action };
                  return <Tag color={meta.color}>{meta.text}</Tag>;
                }
              },
              { title: '操作人', dataIndex: 'auditor_name', width: 120, render: (value) => value || '-' },
              { title: '审核意见', dataIndex: 'comment', render: (value) => value || '-' }
            ]}
          />
        </>
      )}

      {(data.contributors || []).length > 0 && (
        <>
          <Divider orientation="center" style={{ fontWeight: 'bold', fontSize: '16px', margin: '24px 0', color: '#1890ff' }}>完成人列表</Divider>
          <Table
            dataSource={data.contributors || []}
            columns={contributorColumns}
            pagination={false}
            size="small"
            rowKey={(record, index) => index}
          />
        </>
      )}

      <Divider orientation="center" style={{ fontWeight: 'bold', fontSize: '16px', margin: '24px 0', color: '#1890ff' }}>详细表单内容</Divider>

      <Descriptions bordered column={2}>
        {Object.entries(data.details || {}).map(([key, value]) => {
          if (key === 'id' || key === 'achievement_id' || key === 'approver_id') return null;
          const label = fieldLabels[data.type]?.[key] || key;
          return (
            <Descriptions.Item key={key} label={label}>
              {formatDetailValue(value)}
            </Descriptions.Item>
          );
        })}
      </Descriptions>
    </div>
  );
};

export default AchievementFormRenderer;
