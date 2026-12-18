import React, { useState, useEffect, useCallback } from 'react';
import { Modal, Form, Input, DatePicker, InputNumber, message, Spin, Divider, Space, Checkbox, Button, Select, Alert, Upload } from 'antd';
import { PlusOutlined, MinusCircleOutlined, UploadOutlined, DeleteOutlined } from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs';
import API_BASE_URL from '../config';
import { downloadWithAuth } from '../utils/download';
import UserSearchSelect from './UserSearchSelect';
import { 
  nameLabels, 
  dateLabels, 
  roleOptions,
  contributorAddButtonLabels,
  contributorMainLabels,
  contributorSectionTitles,
  nameTips,
  sourceTips
} from '../constants/achievements';

const { Option } = Select;

const AchievementEdit = ({ id, open, onClose, onSave }) => {
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [data, setData] = useState(null);
  const [existingAttachments, setExistingAttachments] = useState([]);
  const [removedAttachmentIds, setRemovedAttachmentIds] = useState([]);
  const [newFileList, setNewFileList] = useState([]);
  const [customFields, setCustomFields] = useState({});
  const [dicts, setDicts] = useState({
    organizations: [],
    'award-types': [],
    'award-levels': [],
    'paper-types': [],
    'standard-types': [],
    'project-categories': [],
    'forest-seed-abbrs': []
  });

  const fetchDicts = useCallback(async () => {
    const types = ['organizations', 'award-types', 'award-levels', 'paper-types', 'standard-types', 'project-categories', 'forest-seed-abbrs'];
    try {
      const results = await Promise.all(
        types.map(t => axios.get(`${API_BASE_URL}/api/dictionaries/${t}`))
      );
      const newDicts = {};
      types.forEach((t, index) => {
        newDicts[t] = results[index].data;
      });
      setDicts(newDicts);
      return newDicts;
    } catch (error) {
      console.error('获取字典失败', error);
      return null;
    }
  }, []);

  const fetchDetails = useCallback(async (loadedDicts) => {
    setLoading(true);
    try {
      const response = await axios.get(`${API_BASE_URL}/api/achievements/${id}`);
      const achievement = response.data;
      setData(achievement);
      setExistingAttachments(achievement.attachments || []);
      
      // 处理日期字段
      const formData = { 
        ...achievement.details,
        name: achievement.name,
        achievement_date: achievement.achievement_date ? dayjs(achievement.achievement_date) : null,
        remarks: achievement.remarks
      };

      // 对支持“其他”自定义输入的单位类字段做回显适配
      const orgNames = new Set((loadedDicts?.organizations || []).map(d => d.name));
      const nextCustom = {};
      ['first_unit', 'assignee', 'owner_unit', 'applicant'].forEach((fieldName) => {
        const val = formData[fieldName];
        if (val && val !== '无' && val !== '待定' && orgNames.size > 0 && !orgNames.has(val)) {
          nextCustom[fieldName] = true;
          formData[fieldName] = '__OTHER__';
          formData[`${fieldName}_custom`] = val;
        }
      });
      setCustomFields(nextCustom);

      // 报告类：把已保存的签批院领导回填到选择框（UserSearchSelect 的值为 JSON 字符串）
      if (achievement.type === 'report') {
        const reportDetails = achievement.details || {};
        if (reportDetails.approver_name) {
          formData.approver = JSON.stringify({
            id: reportDetails.approver_id,
            real_name: reportDetails.approver_name,
            phone: '',
            department: ''
          });
        }
      }

      // 统一处理完成人数据，适配 UserSearchSelect
      const contributors = achievement.contributors || [];
      formData.contributors = contributors.map(c => ({
        user: JSON.stringify({ real_name: c.name, phone: c.phone }),
        role: c.role,
        isMain: c.isMain,
        ranking: c.ranking
      }));

      Object.keys(formData).forEach(key => {
        if (key.includes('date') && formData[key] && key !== 'achievement_date') {
          formData[key] = dayjs(formData[key]);
        }
      });
      
      form.setFieldsValue(formData);
    } catch (error) {
      message.error('获取详情失败');
    } finally {
      setLoading(false);
    }
  }, [id, form]);

  useEffect(() => {
    if (open && id) {
      setData(null);
      setCustomFields({});
      setRemovedAttachmentIds([]);
      setNewFileList([]);
      setExistingAttachments([]);
      fetchDicts().then((loadedDicts) => fetchDetails(loadedDicts));
    } else if (!open) {
      setData(null);
      setCustomFields({});
      form.resetFields();
    }
  }, [open, id, fetchDetails, fetchDicts, form]);

  // 编辑页删除附件：先标记，保存时统一提交给后端删除
  const handleRemoveAttachment = (attachmentId) => {
    setExistingAttachments(prev => prev.filter(att => att.id !== attachmentId));
    setRemovedAttachmentIds(prev => (prev.includes(attachmentId) ? prev : [...prev, attachmentId]));
  };

  const handleOk = async () => {
    if (submitting || !data) return;
    try {
      const values = await form.validateFields();

      if (existingAttachments.length + newFileList.length === 0) {
        message.error('请至少保留或上传 1 个附件');
        return;
      }

      if (newFileList.length > 20) {
        message.error('单次最多上传 20 个新附件');
        return;
      }
      for (const item of newFileList) {
        const f = item.originFileObj || item;
        if (f && f.size > 50 * 1024 * 1024) {
          message.error(`附件 "${f.name}" 超过 50MB 限制`);
          return;
        }
      }

      // 前端去重校验
      const contributors = values.contributors || [];
      const contributorKeySet = new Set();
      for (const c of contributors) {
        if (c.user) {
          const u = JSON.parse(c.user);
          const realName = String(u.real_name || '').trim();
          const phone = String(u.phone || '').trim();
          const contributorKey = `${realName}\u0000${phone}`;
          if (realName && phone && contributorKeySet.has(contributorKey)) {
            message.error(`完成人列表中存在重复人员：${realName} (${phone})。请删除重复项。`);
            return;
          }
          if (realName && phone) contributorKeySet.add(contributorKey);
        }
      }

      // 排名去重校验
      if (!['project', 'transformation'].includes(data.type)) {
        const rankingSet = new Set();
        for (const c of contributors) {
          if (c.ranking) {
            if (rankingSet.has(c.ranking)) {
              message.error(`完成人排名不能重复：第 ${c.ranking} 名出现了多次。`);
              return;
            }
            rankingSet.add(c.ranking);
          }
        }
      }

      const finalContributors = (values.contributors || []).map(c => {
        const u = c.user ? JSON.parse(c.user) : {};
        return { 
          name: u.real_name, 
          phone: u.phone, 
          role: c.role,
          isMain: c.isMain,
          ranking: c.ranking
        };
      }).filter(c => c.name);

      const { name, achievement_date, remarks, contributors: _ignoredContributors, approver, ...rawDetails } = values;

      // 解析“其他”自定义输入字段
      const details = { ...rawDetails };
      Object.keys(details).forEach((key) => {
        if (key.endsWith('_custom')) {
          const baseKey = key.slice(0, -'_custom'.length);
          if (details[baseKey] === '__OTHER__') {
            details[baseKey] = String(details[key] || '').trim();
          }
          delete details[key];
        }
      });

      // dayjs 对象统一转成 YYYY-MM-DD；多选（数组）统一用、连接
      Object.keys(details).forEach(key => {
        const value = details[key];
        if (value && typeof value.format === 'function') {
          details[key] = value.format('YYYY-MM-DD');
        } else if (Array.isArray(value)) {
          details[key] = value.join('、');
        }
      });

      // 处理签批领导（与上传表单保持一致）
      if (data && data.type === 'report' && approver) {
        try {
          const approverUser = JSON.parse(approver);
          details.approver_id = approverUser.id;
          details.approver_name = approverUser.real_name;
        } catch (e) {
          console.error('解析签批领导信息失败', e);
        }
      }

      // 改用 FormData 提交，便于同时携带新增附件
      const formData = new FormData();
      formData.append('name', name || '');
      formData.append('contributors', JSON.stringify(finalContributors));
      if (achievement_date) {
        formData.append('achievement_date', achievement_date.format('YYYY-MM-DD'));
      }
      formData.append('remarks', remarks == null ? '' : remarks);
      formData.append('details', JSON.stringify(details));
      formData.append('removed_attachment_ids', JSON.stringify(removedAttachmentIds));
      newFileList.forEach(item => {
        const file = item.originFileObj || item;
        if (file) formData.append('attachments', file);
      });

      setSubmitting(true);
      await axios.put(`${API_BASE_URL}/api/achievements/${id}`, formData);

      const wasRejected = data && data.status === 'rejected';
      message.success(wasRejected ? '已修改并重新提交审核' : '修改成功');
      onSave();
      onClose();
    } catch (error) {
      if (error?.errorFields) return;
      message.error(error.response?.data?.message || error.message || '修改失败，请检查网络或重试');
    } finally {
      setSubmitting(false);
    }
  };

  const renderOrgSelectWithCustom = (fieldName, label, placeholder, required = true) => (
    <>
      <Form.Item name={fieldName} label={label} rules={required ? [{ required: true, message: `请选择${label}` }] : []}>
        <Select
          placeholder={placeholder}
          showSearch
          allowClear={!required}
          onChange={(val) => {
            setCustomFields(prev => ({ ...prev, [fieldName]: val === '__OTHER__' }));
            if (val !== '__OTHER__') {
              form.setFieldValue(`${fieldName}_custom`, undefined);
            }
          }}
        >
          <Select.Option value="无">无</Select.Option>
          {dicts['organizations'].filter(d => d.name !== '待定').map(d => (
            <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>
          ))}
          <Select.Option value="__OTHER__">其他（手动填写）</Select.Option>
        </Select>
      </Form.Item>
      {customFields[fieldName] && (
        <Form.Item
          name={`${fieldName}_custom`}
          label={`自定义${label}`}
          rules={[{ required: true, whitespace: true, message: `请填写${label}` }]}
        >
          <Input placeholder={`请输入${label}`} />
        </Form.Item>
      )}
    </>
  );

  const renderFields = () => {
    if (!data) return null;
    const type = data.type;
    const hasRanking = !['project', 'transformation'].includes(type);
    const useCheckbox = ['project', 'transformation'].includes(type);
    const isPaper = type === 'paper';

    const commonFields = (
      <>
        {nameTips[type] && (
          <Alert
            message={nameTips[type]}
            type="info"
            showIcon
            style={{ marginBottom: 16, width: 'fit-content' }}
          />
        )}
        <Form.Item 
          name="name" 
          label={nameLabels[type] || "成果名称"} 
          rules={[{ required: true }]}
        >
          <Input />
        </Form.Item>
        
        <Divider orientation="center" style={{ fontWeight: 'bold', fontSize: '16px', margin: '24px 0', color: '#1890ff' }}>
          {contributorSectionTitles[type] || contributorSectionTitles.default}
        </Divider>
        <Form.List name="contributors">
          {(fields, { add, remove }) => (
            <>
              {fields.length > 0 && (
                <Space style={{ display: 'flex', marginBottom: 4 }} align="baseline">
                  <span style={{ display: 'inline-block', width: 250 }}>
                    <span style={{ color: '#ff4d4f', marginRight: 4 }}>*</span>姓名
                  </span>
                  
                  {hasRanking && (
                    <span style={{ display: 'inline-block', width: 80 }}>
                      <span style={{ color: '#ff4d4f', marginRight: 4 }}>*</span>排名
                    </span>
                  )}

                  {isPaper && (
                    <span style={{ display: 'inline-block', width: 150 }}>
                      <span style={{ color: '#ff4d4f', marginRight: 4 }}>*</span>角色
                    </span>
                  )}

                  {useCheckbox && (
                    <span>
                      {contributorMainLabels[type] || contributorMainLabels.default}
                    </span>
                  )}
                </Space>
              )}
              {fields.map(({ key, name, ...restField }) => (
                <Space key={key} style={{ display: 'flex', marginBottom: 8 }} align="baseline">
                  <Form.Item
                    {...restField}
                    name={[name, 'user']}
                    rules={[{ required: true, message: '请搜索并选择员工' }]}
                  >
                    <UserSearchSelect placeholder="搜索姓名/手机号" style={{ width: 250 }} />
                  </Form.Item>
                  
                  {hasRanking && (
                    <Form.Item
                      {...restField}
                      name={[name, 'ranking']}
                      rules={[{ required: true, message: '请输入排名' }]}
                    >
                      <InputNumber min={1} placeholder="排名" style={{ width: 80 }} />
                    </Form.Item>
                  )}

                  {isPaper && (
                    <Form.Item
                      {...restField}
                      name={[name, 'role']}
                      rules={[{ required: true, message: '请选择角色' }]}
                    >
                      <Select placeholder="角色" style={{ width: 150 }}>
                        {roleOptions.map(r => <Option key={r} value={r}>{r}</Option>)}
                      </Select>
                    </Form.Item>
                  )}

                  {useCheckbox && (
                    <Form.Item
                      {...restField}
                      name={[name, 'isMain']}
                      valuePropName="checked"
                    >
                      <Checkbox>
                        {contributorMainLabels[type] || contributorMainLabels.default}
                      </Checkbox>
                    </Form.Item>
                  )}

                  {fields.length > 1 && (
                    <MinusCircleOutlined onClick={() => remove(name)} />
                  )}
                </Space>
              ))}
              <Form.Item>
                <Button type="dashed" onClick={() => add()} block icon={<PlusOutlined />}>
                  {contributorAddButtonLabels[type] || contributorAddButtonLabels.default}
                </Button>
              </Form.Item>
            </>
          )}
        </Form.List>
        <Divider />

        <Form.Item 
          name="achievement_date" 
          label={dateLabels[type] || "成果时间"} 
          rules={[{ required: true }]}
        >
          <DatePicker picker={type === 'forest_seed' ? 'year' : 'date'} style={{ width: '100%' }} />
        </Form.Item>
        {type !== 'forest_seed' && (
          <Form.Item name="remarks" label="备注"><Input.TextArea rows={3} /></Form.Item>
        )}
      </>
    );

    switch (type) {
      case 'paper':
        return (
          <>
            {commonFields}
            {renderOrgSelectWithCustom('first_unit', '第一完成单位', '请选择第一完成单位', true)}

            <Form.Item name="paper_type" label="论文水平" rules={[{ required: true }]}>
              <Select placeholder="请选择论文水平">
                {dicts['paper-types'].filter(d => d.name !== '待定').map(d => <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>)}
              </Select>
            </Form.Item>
            
            <Form.Item name="journal_name" label="期刊名称"><Input /></Form.Item>
            <Form.Item name="doi" label="DOI"><Input /></Form.Item>
          </>
        );
      case 'project':
        return (
          <>
            {commonFields}
            <Form.Item name="project_category" label="项目分类">
              <Select placeholder="请选择项目分类">
                {dicts['project-categories'].filter(d => d.name !== '待定').map(d => <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>)}
              </Select>
            </Form.Item>
            {sourceTips[type] && (
              <Alert
                message={sourceTips[type]}
                type="info"
                showIcon
                style={{ marginBottom: 16, width: 'fit-content' }}
              />
            )}
            <Form.Item name="source" label="项目来源"><Input /></Form.Item>
          </>
        );
      case 'award':
        return (
          <>
            {commonFields}
            <Form.Item name="award_type" label="奖励种类">
              <Select placeholder="请选择奖励种类">
                {dicts['award-types'].filter(d => d.name !== '待定').map(d => <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>)}
              </Select>
            </Form.Item>
            <Form.Item name="award_level" label="奖励等级">
              <Select placeholder="请选择奖励等级">
                {dicts['award-levels'].filter(d => d.name !== '待定').map(d => <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>)}
              </Select>
            </Form.Item>
            <Form.Item name="award_unit" label="授奖单位">
              <Input placeholder="请输入授奖单位" />
            </Form.Item>
          </>
        );
      case 'standard':
        return (
          <>
            {commonFields}
            <Form.Item name="standard_type" label="标准种类">
              <Select placeholder="请选择标准种类">
                {dicts['standard-types'].filter(d => d.name !== '待定').map(d => <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>)}
              </Select>
            </Form.Item>
            <Form.Item name="standard_no" label="标准编号" rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item name="implement_date" label="实施日期"><DatePicker style={{ width: '100%' }} /></Form.Item>
          </>
        );
      case 'monograph':
        return (
          <>
            {commonFields}
            <Form.Item name="publisher" label="出版社" rules={[{ required: true, message: '请填写出版社' }]}><Input /></Form.Item>
            <Form.Item name="isbn" label="ISBN" rules={[{ required: true, message: '请填写 ISBN' }]}><Input /></Form.Item>
          </>
        );
      case 'report':
        return (
          <>
            {commonFields}
            <Form.Item name="report_type" label="技术报告类型" rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item name="recipient" label="发布（提报）对象" rules={[{ required: true }]}><Input /></Form.Item>
            <Form.Item
              name="approver"
              label="签批院领导"
              rules={[{ required: true, message: '请选择签批院领导' }]}
              tooltip="仅显示领导层部门的用户"
            >
              <UserSearchSelect placeholder="搜索并选择签批领导" leaderOnly={true} />
            </Form.Item>
          </>
        );
      case 'plan':
        return (
          <>
            {commonFields}
          </>
        );
      case 'patent':
        return (
          <>
            {commonFields}
            <Form.Item name="patent_no" label="专利号" rules={[{ required: true }]}><Input /></Form.Item>
            {renderOrgSelectWithCustom('assignee', '权利人', '请选择权利人', true)}
            <Form.Item name="patent_type" label="专利类型" rules={[{ required: true }]}>
              <Select placeholder="请选择专利类型">
                <Select.Option value="发明专利">发明专利</Select.Option>
                <Select.Option value="实用新型专利">实用新型专利</Select.Option>
                <Select.Option value="外观设计专利">外观设计专利</Select.Option>
              </Select>
            </Form.Item>
          </>
        );
      case 'transformation':
        return (
          <>
            {commonFields}
            <Form.Item name="project_category" label="项目分类">
              <Select placeholder="请选择项目分类">
                {dicts['project-categories'].filter(d => d.name !== '待定').map(d => <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>)}
              </Select>
            </Form.Item>
            <Form.Item name="trans_method" label="转化方式"><Input /></Form.Item>
            <Form.Item name="trans_amount" label="转化金额 (元)"><InputNumber style={{ width: '100%' }} /></Form.Item>
          </>
        );
      case 'software':
        return (
          <>
            {commonFields}
            <Form.Item name="reg_no" label="登记号" rules={[{ required: true }]}><Input /></Form.Item>
            {renderOrgSelectWithCustom('owner_unit', '著作权人', '请选择著作权人', true)}
            <Form.Item name="acquisition_method" label="权利取得方式" rules={[{ required: true }]}>
              <Select placeholder="请选择权利取得方式">
                <Select.Option value="原始取得">原始取得</Select.Option>
                <Select.Option value="继受取得">继受取得</Select.Option>
              </Select>
            </Form.Item>
            <Form.Item name="scope" label="权利范围" rules={[{ required: true }]}>
              <Select placeholder="请选择权利范围">
                <Select.Option value="全部权利">全部权利</Select.Option>
                <Select.Option value="部分权利">部分权利</Select.Option>
              </Select>
            </Form.Item>
          </>
        );
      case 'forest_seed':
        return (
          <>
            {commonFields}
            <Form.Item name="cert_no_abbr" label="编号简称">
              <Select placeholder="请选择编号简称" showSearch allowClear>
                {dicts['forest-seed-abbrs'].filter(d => d.name !== '待定').map(d => <Select.Option key={d.id} value={d.name}>{d.name}</Select.Option>)}
              </Select>
            </Form.Item>
            <Form.Item name="cert_no" label="编号" rules={[{ required: true }]}><Input /></Form.Item>
            {renderOrgSelectWithCustom('applicant', '申请人', '请选择申请人', true)}
            <Form.Item name="approve_type" label="通过类别" rules={[{ required: true }]}>
              <Select placeholder="请选择通过类别" allowClear>
                <Select.Option value="审定">审定</Select.Option>
                <Select.Option value="认定">认定</Select.Option>
              </Select>
            </Form.Item>
          </>
        );
      default:
        return null;
    }
  };

  const isRejected = !!(data && data.status === 'rejected');

  return (
    <Modal
      title={isRejected ? '修改成果信息（保存后重新提交审核）' : '修改成果信息'}
      open={open}
      onOk={handleOk}
      confirmLoading={submitting}
      onCancel={onClose}
      okText={isRejected ? '保存并重新提交' : '保存'}
      width={700}
      destroyOnHidden
    >
      <Spin spinning={loading}>
        {isRejected && (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 16 }}
            title="该成果已被驳回，修改保存后将重新进入待审核"
            description={data.audit_comment ? `驳回意见：${data.audit_comment}` : '审核人未填写驳回意见'}
          />
        )}
        <Form form={form} layout="vertical">
          {renderFields()}
        </Form>

        <Divider orientation="center" style={{ fontWeight: 'bold', fontSize: '16px', margin: '24px 0', color: '#1890ff' }}>
          附件
        </Divider>
        <Space orientation="vertical" style={{ width: '100%' }} size="small">
          {existingAttachments.length === 0 && (
            <span style={{ color: '#999' }}>暂无附件</span>
          )}
          {existingAttachments.map(att => (
            <Space key={att.id}>
              <Button
                type="link"
                style={{ padding: 0 }}
                onClick={async () => {
                  try {
                    await downloadWithAuth(
                      `${API_BASE_URL}/api/achievements/attachments/${att.id}/download`,
                      att.file_name
                    );
                  } catch {
                    message.error('附件下载失败');
                  }
                }}
              >
                {att.file_name}
              </Button>
              <Button
                type="link"
                size="small"
                danger
                icon={<DeleteOutlined />}
                onClick={() => handleRemoveAttachment(att.id)}
              >
                删除
              </Button>
            </Space>
          ))}
          <Upload
            multiple
            fileList={newFileList}
            beforeUpload={() => false}
            onChange={({ fileList }) => setNewFileList(fileList)}
          >
            <Button icon={<UploadOutlined />}>新增附件</Button>
          </Upload>
          <span style={{ color: '#999', fontSize: 12 }}>
            单个文件不超过 50MB，单次最多 20 个；删除的附件在保存后生效。
          </span>
        </Space>
      </Spin>
    </Modal>
  );
};

export default AchievementEdit;
