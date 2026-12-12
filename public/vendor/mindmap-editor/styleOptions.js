// styleOptions.js：节点样式与全局样式的枚举常量（对齐参考项目 simple-mind-map 的 config/zh.js）。
// 供 sidebar-style.js（节点样式）与 sidebar-global.js（全局样式）共用，避免枚举散落。

// 字体列表（选项以对应字体预览）
export const FONT_FAMILY_LIST = [
  { name: '宋体', value: '宋体, SimSun, Songti SC' },
  { name: '微软雅黑', value: '微软雅黑, Microsoft YaHei' },
  { name: '楷体', value: '楷体, 楷体_GB2312, SimKai, STKaiti' },
  { name: '黑体', value: '黑体, SimHei, Heiti SC' },
  { name: '隶书', value: '隶书, SimLi' },
  { name: 'Andale Mono', value: 'andale mono' },
  { name: 'Arial', value: 'arial, helvetica, sans-serif' },
  { name: 'Arial Black', value: 'arial black, avant garde' },
  { name: 'Comic Sans Ms', value: 'comic sans ms' },
  { name: 'Impact', value: 'impact, chicago' },
  { name: 'Times New Roman', value: 'times new roman' },
  { name: 'Sans-Serif', value: 'sans-serif' },
  { name: 'Serif', value: 'serif' },
];

// 字号
export const FONT_SIZE_LIST = [10, 12, 14, 16, 18, 24, 32, 48];

// 边框/线条宽度
export const LINE_WIDTH_LIST = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

// 虚线样式
export const DASHARRAY_LIST = [
  { name: '实线', value: 'none' },
  { name: '虚线1', value: '5,5' },
  { name: '虚线2', value: '10,10' },
  { name: '虚线3', value: '20,10,5,5,5,10' },
  { name: '虚线4', value: '5,5,1,5' },
  { name: '虚线5', value: '15,10,5,10,15' },
  { name: '虚线6', value: '1,5' },
  { name: '虚线7', value: '6,4' },
];

// 圆角
export const BORDER_RADIUS_LIST = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

// 形状
export const SHAPE_LIST = [
  { name: '矩形', value: 'rectangle' },
  { name: '菱形', value: 'diamond' },
  { name: '平行四边形', value: 'parallelogram' },
  { name: '圆角矩形', value: 'roundedRectangle' },
  { name: '八角矩形', value: 'octagonalRectangle' },
  { name: '外三角矩形', value: 'outerTriangularRectangle' },
  { name: '内三角矩形', value: 'innerTriangularRectangle' },
  { name: '椭圆', value: 'ellipse' },
  { name: '圆', value: 'circle' },
];

// 形状 SVG path（供下拉预览用，与库 Shape 枚举对齐）
export const SHAPE_PATH_MAP = {
  rectangle: 'M 4 12 L 4 3 L 56 3 L 56 21 L 4 21 L 4 12 Z',
  diamond: 'M 4 12 L 30 3 L 56 12 L 30 21 L 4 12 Z',
  parallelogram: 'M 10 3 L 56 3 L 50 21 L 4 21 L 10 3 Z',
  roundedRectangle: 'M 13 3 L 47 3 A 9 9 0, 0 1 47 21 L 13 21 A 9 9 0, 0 1 13 3 Z',
  octagonalRectangle: 'M 4 12 L 4 9 L 10 3 L 50 3 L 56 9 L 56 15 L 50 21 L 10 21 L 4 15 L 4 12 Z',
  outerTriangularRectangle: 'M 4 12 L 10 3 L 50 3 L 56 12 L 50 21 L 10 21 L 4 12 Z',
  innerTriangularRectangle: 'M 10 12 L 4 3 L 56 3 L 50 12 L 56 21 L 4 21 L 10 12 Z',
  ellipse: 'M 4 12 A 26 9 0, 1, 0 30 3 A 26 9 0, 0, 0 4 12 Z',
  circle: 'M 21 12 A 9 9 0, 1, 0 30 3 A 9 9 0, 0, 0 21 12 Z',
};

// 文本对齐
export const ALIGN_LIST = [
  { name: '左对齐', value: 'left' },
  { name: '居中对齐', value: 'center' },
  { name: '右对齐', value: 'right' },
];

// 文字装饰（下划线/删除线/上划线）
export const TEXT_DECORATION_LIST = [
  { name: '无', value: 'none' },
  { name: '下划线', value: 'underline' },
  { name: '删除线', value: 'line-through' },
  { name: '上划线', value: 'overline' },
];

// 渐变方向（value 为编号，start/end 为方向向量，与库 linearGradientDir 对齐）
export const GRADIENT_DIR_LIST = [
  { name: '从左到右', value: '1', start: [0, 0], end: [1, 0] },
  { name: '从右到左', value: '2', start: [1, 0], end: [0, 0] },
  { name: '从上到下', value: '3', start: [0, 0], end: [0, 1] },
  { name: '从下到上', value: '4', start: [0, 1], end: [0, 0] },
  { name: '从左上到右下', value: '5', start: [0, 0], end: [1, 1] },
  { name: '从左下到右上', value: '6', start: [0, 1], end: [1, 0] },
  { name: '从右上到左下', value: '7', start: [1, 0], end: [0, 1] },
  { name: '从右下到左上', value: '8', start: [1, 1], end: [0, 0] },
];

// 连线风格
export const LINE_STYLE_LIST = [
  { name: '直线', value: 'straight' },
  { name: '曲线', value: 'curve' },
  { name: '直连', value: 'direct' },
];

// 曲线风格中根节点连线是否与其他节点一致
export const ROOT_LINE_KEEP_SAME_LIST = [
  { name: '括号', value: false },
  { name: '大括号', value: true },
];

// 曲线风格中根节点连线起始位置
export const ROOT_LINE_START_POS_LIST = [
  { name: '中心', value: false },
  { name: '边缘', value: true },
];

// 连线圆角
export const LINE_RADIUS_LIST = [0, 2, 5, 7, 10, 12, 15];

// 背景图重复方式
export const BG_REPEAT_LIST = [
  { name: '不重复', value: 'no-repeat' },
  { name: '重复', value: 'repeat' },
  { name: '水平方向重复', value: 'repeat-x' },
  { name: '垂直方向重复', value: 'repeat-y' },
];

// 背景图位置
export const BG_POSITION_LIST = [
  { name: '默认', value: '0% 0%' },
  { name: '左上', value: 'left top' },
  { name: '左中', value: 'left center' },
  { name: '左下', value: 'left bottom' },
  { name: '右上', value: 'right top' },
  { name: '右中', value: 'right center' },
  { name: '右下', value: 'right bottom' },
  { name: '中上', value: 'center top' },
  { name: '居中', value: 'center center' },
  { name: '中下', value: 'center bottom' },
];

// 背景图大小
export const BG_SIZE_LIST = [
  { name: '自动', value: 'auto' },
  { name: '覆盖', value: 'cover' },
  { name: '保持', value: 'contain' },
];

// 图片布局方式
export const IMG_PLACEMENT_LIST = [
  { name: '上', value: 'top' },
  { name: '下', value: 'bottom' },
  { name: '左', value: 'left' },
  { name: '右', value: 'right' },
];

// 标签布局方式
export const TAG_PLACEMENT_LIST = [
  { name: '右', value: 'right' },
  { name: '下', value: 'bottom' },
];

// 彩虹线条预设配色方案
export const RAINBOW_OPTIONS = [
  { name: '不使用', value: 'close' },
  {
    name: '配色1',
    value: 'colors1',
    list: ['rgb(255, 213, 73)', 'rgb(255, 136, 126)', 'rgb(107, 225, 141)', 'rgb(151, 171, 255)', 'rgb(129, 220, 242)', 'rgb(255, 163, 125)', 'rgb(152, 132, 234)'],
  },
  {
    name: '配色2',
    value: 'colors2',
    list: ['rgb(248, 93, 93)', 'rgb(255, 151, 84)', 'rgb(255, 214, 69)', 'rgb(73, 205, 140)', 'rgb(64, 192, 255)', 'rgb(84, 110, 214)', 'rgb(164, 93, 220)'],
  },
  {
    name: '配色3',
    value: 'colors3',
    list: ['rgb(140, 240, 231)', 'rgb(74, 210, 255)', 'rgb(65, 168, 243)', 'rgb(49, 128, 205)', 'rgb(188, 226, 132)', 'rgb(113, 215, 123)', 'rgb(120, 191, 109)'],
  },
  {
    name: '配色4',
    value: 'colors4',
    list: ['rgb(169, 98, 99)', 'rgb(245, 125, 123)', 'rgb(254, 183, 168)', 'rgb(251, 218, 171)', 'rgb(138, 163, 181)', 'rgb(131, 127, 161)', 'rgb(84, 83, 140)'],
  },
  {
    name: '配色5',
    value: 'colors5',
    list: ['rgb(255, 229, 142)', 'rgb(254, 158, 41)', 'rgb(248, 119, 44)', 'rgb(232, 82, 80)', 'rgb(182, 66, 98)', 'rgb(99, 54, 99)', 'rgb(65, 40, 82)'],
  },
  {
    name: '配色6',
    value: 'colors6',
    list: ['rgb(171, 227, 209)', 'rgb(107, 201, 196)', 'rgb(55, 170, 169)', 'rgb(18, 135, 131)', 'rgb(74, 139, 166)', 'rgb(75, 105, 150)', 'rgb(57, 75, 133)'],
  },
];