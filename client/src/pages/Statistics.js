import React, { useState, useEffect } from 'react';
import { Row, Col, Card, message, Spin, Typography, Table, Tag, Button, Select, Radio } from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, 
  PieChart, Pie, Cell, Brush, Line, 
  Radar, RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  Area, ComposedChart
} from 'recharts';
import axios from 'axios';
import API_BASE_URL from '../config';

const { Title } = Typography;
const { Option } = Select;

const Statistics = () => {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [data, setData] = useState(null);
  
  // 筛选状态
  const [pieYear, setPieYear] = useState('all');
  const [radarYear, setRadarYear] = useState('all');
  const [barYear, setBarYear] = useState('all');
  const [trendMode, setTrendMode] = useState('month'); // 'month' | 'year'
  
  // 视图状态
  const [viewMode, setViewMode] = useState('chart'); // 'chart' | 'list'
  const [detailList, setDetailList] = useState([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTitle, setDetailTitle] = useState('');

  useEffect(() => {
    fetchStatistics();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchStatistics = async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const response = await axios.get(`${API_BASE_URL}/api/statistics`);
      setData(response.data);
    } catch (error) {
      setLoadError(true);
      message.error('获取统计数据失败');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return <div style={{ textAlign: 'center', padding: '50px' }}><Spin size="large" /></div>;
  }

  if (loadError || !data) {
    return (
      <div style={{ textAlign: 'center', padding: '50px' }}>
        <p style={{ color: '#888', marginBottom: 16 }}>统计数据加载失败</p>
        <Button type="primary" onClick={fetchStatistics}>重新加载</Button>
      </div>
    );
  }

  const typeMap = {
    paper: '论文', project: '项目', award: '奖励', standard: '标准',
    monograph: '专著', report: '技术报告', plan: '规划', patent: '专利',
    transformation: '成果转化', software: '软著', forest_seed: '林木良种'
  };

  // 提取所有年份
  const deptTypeDetails = Array.isArray(data.deptTypeDetails) ? data.deptTypeDetails : [];
  const years = [...new Set(deptTypeDetails.map(item => item.year))].filter(y => y).sort((a, b) => b - a);

  // 动态颜色生成器
  const generateColor = (index) => {
    const hue = (index * 137.508) % 360;
    return `hsl(${hue}, 65%, 40%)`;
  };

  // --- 数据处理逻辑 ---

  // 1. 处理饼图数据 (按部门统计)
  const processPieData = () => {
    const deptMap = {};
    data.deptTypeDetails.forEach(item => {
      if (pieYear !== 'all' && String(item.year) !== String(pieYear)) return;
      
      if (!deptMap[item.department]) {
        deptMap[item.department] = { name: item.department, value: 0 };
      }
      deptMap[item.department].value += parseInt(item.count);
    });
    return Object.values(deptMap).sort((a, b) => b.value - a.value);
  };
  const pieData = processPieData();
  const pieColors = pieData.map((_, index) => generateColor(index));

  // 2. 处理雷达图数据 (按类型统计)
  const processRadarData = () => {
    const typeCountMap = {};
    data.deptTypeDetails.forEach(item => {
      if (radarYear !== 'all' && String(item.year) !== String(radarYear)) return;
      
      const typeName = typeMap[item.type] || item.type;
      if (!typeCountMap[item.type]) {
        typeCountMap[item.type] = { 
          typeKey: item.type, 
          name: typeName, 
          value: 0 
        };
      }
      typeCountMap[item.type].value += parseInt(item.count);
    });
    // 确保所有类型都存在，即使数量为0
    Object.keys(typeMap).forEach(key => {
      if (!typeCountMap[key]) {
        typeCountMap[key] = { typeKey: key, name: typeMap[key], value: 0 };
      }
    });
    return Object.values(typeCountMap).sort((a, b) => a.value - b.value);
  };
  const radarData = processRadarData();

  // 3. 处理柱状图数据 (按部门分组)
  const processBarData = () => {
    const deptMap = {};
    data.deptTypeDetails.forEach(item => {
      if (barYear !== 'all' && String(item.year) !== String(barYear)) return;

      if (!deptMap[item.department]) {
        deptMap[item.department] = { name: item.department, total: 0 };
      }
      const typeName = typeMap[item.type] || item.type;
      const count = parseInt(item.count);
      
      if (!deptMap[item.department][typeName]) {
        deptMap[item.department][typeName] = count;
      } else {
        deptMap[item.department][typeName] += count;
      }
      deptMap[item.department].total += count;
    });
    return Object.values(deptMap).sort((a, b) => b.total - a.total); // 按总量降序
  };
  const barData = processBarData();
  const allTypes = Object.values(typeMap);
  const typeColorMap = {};
  allTypes.forEach((type, index) => {
    typeColorMap[type] = generateColor(index);
  });

  // 4. 处理趋势图数据 (按月/按年) - 累计模式
  const processTrendData = () => {
    if (!data || !data.byMonth || data.byMonth.length === 0) return [];

    // 1. 获取所有涉及的月份并排序（过滤非法或空月份）
    const monthRegex = /^\d{4}-\d{2}$/;
    const allMonthsSet = new Set();
    (data.byMonth || []).forEach(item => {
      if (item?.month && monthRegex.test(item.month)) allMonthsSet.add(item.month);
    });
    (data.deptTrendDetails || []).forEach(item => {
      if (item?.month && monthRegex.test(item.month)) allMonthsSet.add(item.month);
    });
    let sortedMonths = Array.from(allMonthsSet).sort();

    if (sortedMonths.length === 0) return [];

    // 2. 生成连续的月份序列 (从最早到最晚)
    const startMonth = sortedMonths[0];
    const endMonth = sortedMonths[sortedMonths.length - 1];
    const fullMonths = [];
    
    let [currY, currM] = startMonth.split('-').map(Number);
    const [endY, endM] = endMonth.split('-').map(Number);
    
    while (currY < endY || (currY === endY && currM <= endM)) {
      fullMonths.push(`${currY}-${String(currM).padStart(2, '0')}`);
      currM++;
      if (currM > 12) {
        currM = 1;
        currY++;
      }
    }

    // 3. 构建基础数据映射 (增量数据)
    const incrementMap = {}; 
    fullMonths.forEach(m => {
        incrementMap[m] = { '全单位': 0 };
    });

    (data.byMonth || []).forEach(item => {
        if(incrementMap[item.month]) incrementMap[item.month]['全单位'] = parseInt(item.count);
    });

    (data.deptTrendDetails || []).forEach(item => {
        if(incrementMap[item.month]) {
            incrementMap[item.month][item.department] = parseInt(item.count);
        }
    });

    // 4. 计算累计值
    let result = [];
    const cumulativeCounts = { '全单位': 0 }; 
    const allDepts = [...new Set((data.deptTrendDetails || []).map(item => item.department))];
    allDepts.forEach(d => cumulativeCounts[d] = 0);

    fullMonths.forEach(month => {
        const entry = { name: month, rawMonth: month };
        const increments = incrementMap[month];

        // 更新全单位累计
        cumulativeCounts['全单位'] += (increments['全单位'] || 0);
        entry['全单位'] = cumulativeCounts['全单位'];

        // 更新各部门累计
        allDepts.forEach(dept => {
            cumulativeCounts[dept] += (increments[dept] || 0);
            entry[dept] = cumulativeCounts[dept];
        });

        result.push(entry);
    });

    // 5. 如果是按年模式，取每年最后一个月的数据 (即该年的最终累计值)
    if (trendMode === 'year') {
      const yearMap = {};
      result.forEach(item => {
        const year = item.name.substring(0, 4);
        yearMap[year] = { ...item, name: year };
      });
      result = Object.values(yearMap).sort((a, b) => a.name.localeCompare(b.name));
    }

    return result;
  };
  const trendData = processTrendData();
  const allDepts = data ? [...new Set((data.deptTrendDetails || []).map(item => item.department))] : [];
  const deptColorMap = {};
  allDepts.forEach((dept, index) => {
    deptColorMap[dept] = generateColor(index + 5);
  });

  // --- 交互逻辑 ---

  const handlePieClick = async (entry) => {
    if (!entry) return;
    setDetailTitle(`${entry.name} 成果列表 ${pieYear !== 'all' ? `(${pieYear}年)` : ''}`);
    fetchDetailList({ department: entry.name, year: pieYear });
  };

  const handleRadarClick = (data) => {
    if (!data) return;

    let item = null;

    // 1. 处理 PolarAngleAxis (Label) 点击 (手动构造的 payload)
    if (data.payload && data.payload.value && !data.payload.typeKey) {
        item = radarData.find(d => d.name === data.payload.value);
    }
    // 2. 处理 Radar 组件直接点击 (返回 props，包含 payload)
    else if (data.payload && data.payload.typeKey) {
        item = data.payload;
    }
    // 3. 处理 Radar 组件直接点击 (可能直接返回数据对象)
    else if (data.typeKey) {
        item = data;
    }
    // 4. 处理 RadarChart onClick (点击图表区域，返回 state)
    else if (data.activePayload && data.activePayload.length > 0) {
        item = data.activePayload[0].payload;
    }

    if (item && item.typeKey) {
        setDetailTitle(`${item.name} 列表 ${radarYear !== 'all' ? `(${radarYear}年)` : ''}`);
        fetchDetailList({ type: item.typeKey, year: radarYear });
    }
  };
  
  // 专门处理 RadarChart 的 Label 点击 (如果支持)
  // 由于 Recharts 限制，这里主要依赖 Radar 图形点击

  const fetchDetailList = async ({ department, type, year }) => {
    setViewMode('list');
    setDetailLoading(true);
    setDetailList([]);

    const params = { status: 'approved' };
    if (department) params.department = department;
    if (type) params.type = type;
    if (year && year !== 'all') {
      params.startDate = `${year}-01-01`;
      params.endDate = `${year}-12-31`;
    }

    try {
      const response = await axios.get(`${API_BASE_URL}/api/achievements`, {
        params
      });
      setDetailList(response.data);
    } catch (error) {
      message.error('获取详情列表失败');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleBack = () => {
    setViewMode('chart');
    setDetailList([]);
  };

  const detailColumns = [
    { title: '成果名称', dataIndex: 'name', key: 'name', ellipsis: true },
    {
      title: '主要完成人',
      dataIndex: 'main_contributors',
      key: 'main_contributors',
      ellipsis: true,
      render: (text, record) => {
        if (text) return text;
        const mains = (record.contributors || []).filter(c => c.isMain).map(c => c.name);
        return mains.length > 0 ? mains.join('、') : '-';
      }
    },
    { title: '归属部门', dataIndex: 'assigned_departments', key: 'assigned_departments', render: (depts) => depts ? depts.join(', ') : '-' },
    {
      title: '日期',
      dataIndex: 'achievement_date',
      key: 'achievement_date',
      render: (text, record) => text
        ? (record.type === 'forest_seed' ? String(new Date(text).getFullYear()) : new Date(text).toLocaleDateString())
        : '-',
      width: 120
    },
    { 
      title: '状态', dataIndex: 'status', key: 'status', width: 100,
      render: (status) => {
        const colors = { pending: 'orange', approved: 'green', rejected: 'red' };
        const texts = { pending: '待审核', approved: '已通过', rejected: '已驳回' };
        return <Tag color={colors[status]}>{texts[status]}</Tag>;
      }
    }
  ];

  if (viewMode === 'list') {
    return (
      <div style={{ padding: '24px' }}>
        <div style={{ marginBottom: 24, display: 'flex', alignItems: 'center' }}>
          <Button icon={<ArrowLeftOutlined />} onClick={handleBack} style={{ marginRight: 16 }}>返回</Button>
          <Title level={2} style={{ margin: 0 }}>{detailTitle}</Title>
        </div>
        <Card variant="borderless">
          <Table columns={detailColumns} dataSource={detailList} rowKey="id" loading={detailLoading} pagination={{ pageSize: 10 }} />
        </Card>
      </div>
    );
  }

  return (
    <div style={{ padding: '24px' }}>
      <Title level={2} style={{ marginBottom: '32px' }}>统计分析概览</Title>
      
      <Row gutter={[24, 24]}>
        {/* 1. 部门分布 (饼图) */}
        <Col span={12}>
          <Card 
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>部门成果分布 (占比)</span>
                <Select value={pieYear} size="small" style={{ width: 100 }} onChange={setPieYear}>
                  <Option value="all">全部年份</Option>
                  {years.map(year => <Option key={year} value={year}>{year}年</Option>)}
                </Select>
              </div>
            } 
            variant="borderless"
          >
            <div style={{ width: '100%', height: 300 }}>
              <ResponsiveContainer>
                <PieChart>
                  <Pie
                    data={pieData}
                    cx="50%"
                    cy="50%"
                    labelLine={true}
                    label={({ name, percent }) => `${name} (${(percent * 100).toFixed(0)}%)`}
                    outerRadius={80}
                    fill="#8884d8"
                    dataKey="value"
                    onClick={handlePieClick}
                    style={{ cursor: 'pointer' }}
                  >
                    {pieData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={pieColors[index % pieColors.length]} style={{ cursor: 'pointer' }} />
                    ))}
                  </Pie>
                  <Tooltip />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </Col>

        {/* 2. 类型分布 (雷达图) */}
        <Col span={12}>
          <Card 
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>成果类型分布 (均衡度)</span>
                <Select value={radarYear} size="small" style={{ width: 100 }} onChange={setRadarYear}>
                  <Option value="all">全部年份</Option>
                  {years.map(year => <Option key={year} value={year}>{year}年</Option>)}
                </Select>
              </div>
            } 
            variant="borderless"
          >
            <div style={{ width: '100%', height: 300 }}>
              <ResponsiveContainer>
                <RadarChart cx="50%" cy="50%" outerRadius="80%" data={radarData} onClick={handleRadarClick}>
                  <defs>
                    <linearGradient id="radarGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#1890ff" stopOpacity={0.8}/>
                      <stop offset="95%" stopColor="#1890ff" stopOpacity={0.1}/>
                    </linearGradient>
                  </defs>
                  <PolarGrid stroke="#e8e8e8" />
                  <PolarAngleAxis 
                    dataKey="name" 
                    onClick={(data) => handleRadarClick({ payload: data })} 
                    style={{ cursor: 'pointer', fontSize: '12px', fontWeight: 'bold' }} 
                    tick={{ fill: '#666' }}
                  />
                  <PolarRadiusAxis angle={30} domain={[0, 'auto']} tick={false} axisLine={false} />
                  <Radar
                    name="成果数量"
                    dataKey="value"
                    stroke="#1890ff"
                    strokeWidth={2}
                    fill="url(#radarGradient)"
                    fillOpacity={0.6}
                    isAnimationActive={false}
                    onClick={handleRadarClick}
                    style={{ cursor: 'pointer' }}
                  />
                  <Tooltip 
                    contentStyle={{ borderRadius: '8px', border: 'none', boxShadow: '0 2px 8px rgba(0,0,0,0.15)' }}
                    itemStyle={{ color: '#1890ff' }}
                  />
                </RadarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </Col>

        {/* 3. 部门成果种类统计 (分组柱状图) */}
        <Col span={24}>
          <Card 
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>各部门成果种类统计</span>
                <Select value={barYear} style={{ width: 120 }} onChange={setBarYear}>
                  <Option value="all">全部年份</Option>
                  {years.map(year => <Option key={year} value={year}>{year}年</Option>)}
                </Select>
              </div>
            } 
            variant="borderless"
          >
            <div style={{ width: '100%', overflowX: 'auto' }}>
              <div style={{ minWidth: '100%', width: barData.length > 8 ? barData.length * 100 : '100%', height: 400 }}>
                <ResponsiveContainer>
                  <BarChart data={barData} margin={{ top: 20, right: 30, left: 20, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" />
                    <YAxis />
                    <Tooltip />
                    <Legend />
                    {allTypes.map((typeName) => (
                      <Bar 
                        key={typeName} 
                        dataKey={typeName} 
                        fill={typeColorMap[typeName]} 
                      />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </Card>
        </Col>

        {/* 4. 全单位与部门增长对比 (双轴组合图) */}
        <Col span={24}>
          <Card 
            title={
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>全单位与部门增长对比 (双轴组合图)</span>
                <Radio.Group value={trendMode} onChange={e => setTrendMode(e.target.value)} buttonStyle="solid">
                  <Radio.Button value="month">按月</Radio.Button>
                  <Radio.Button value="year">按年</Radio.Button>
                </Radio.Group>
              </div>
            } 
            variant="borderless"
          >
            <div style={{ width: '100%', height: 400 }}>
              {trendData.length > 0 ? (
                <ResponsiveContainer>
                  <ComposedChart data={trendData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" />
                    <YAxis yAxisId="left" label={{ value: '全单位总量', angle: -90, position: 'insideLeft' }} />
                    <YAxis yAxisId="right" orientation="right" label={{ value: '部门总量', angle: 90, position: 'insideRight' }} />
                    <Tooltip />
                    <Legend />
                    <Brush 
                      dataKey="name" 
                      height={30} 
                      stroke="#8884d8" 
                      startIndex={trendMode === 'month' && trendData.length > 12 ? trendData.length - 12 : 0}
                    />
                    {/* 背景：全单位总量 (面积图) */}
                    <Area 
                      type="monotone" 
                      dataKey="全单位" 
                      fill="#f0f0f0" 
                      stroke="#8884d8" 
                      yAxisId="left" 
                    />
                    {/* 前景：各部门趋势 (折线图) */}
                    {allDepts.map((dept) => (
                      <Line 
                        key={dept} 
                        type="monotone" 
                        dataKey={dept} 
                        stroke={deptColorMap[dept]} 
                        strokeWidth={2}
                        dot={false}
                        yAxisId="right"
                      />
                    ))}
                  </ComposedChart>
                </ResponsiveContainer>
              ) : (
                <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#999' }}>
                  暂无数据
                </div>
              )}
            </div>
          </Card>
        </Col>
      </Row>
    </div>
  );
};

export default Statistics;
