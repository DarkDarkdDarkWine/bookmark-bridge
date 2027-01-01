// 两处“潮汐表”链接故意相同，另保留一个空文件夹。
export const sample = [
  { id: 'trip', parentId: null, title: '旅行计划' },
  { id: 'north', parentId: 'trip', title: '北海岸' },
  { id: 'tide', parentId: 'north', title: '潮汐表', url: 'https://example.org/tides?port=3#today' },
  { id: 'map', parentId: 'north', title: '步道地图', url: 'https://example.com/trail' },
  { id: 'read', parentId: null, title: '稍后阅读' },
  { id: 'saved', parentId: 'read', title: '出发前看潮汐', url: 'https://example.org/tides?port=3#today' },
  { id: 'empty', parentId: 'read', title: '待整理' },
];
