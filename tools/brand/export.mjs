// 生成发布用 PNG。只有更换图稿时需要运行，常规构建直接使用 brand 目录的导出物。
import {join} from 'node:path';
import sharp from 'sharp';
const dir=join(import.meta.dirname,'..','..','brand');
const master=join(dir,'bookmark-bridge.png');
const {width,height,hasAlpha}=await sharp(master).metadata();
if(width!==1254||height!==1254||!hasAlpha)throw Error('源图规格变化，请重新核对图标边界。');
// 以图块的可见边界为导出框，移除画布外围透明留白。128 档保留商店要求的透明安全区。
const bounds={left:15,top:32,width:1219,height:1201};
for(const size of [16,32,48,128,512]) {
  const pad=size===128?16:0, side=size-2*pad;
  await sharp(master).extract(bounds).resize(side,side,{fit:'fill',kernel:'lanczos3'})
    .extend({left:pad,top:pad,right:pad,bottom:pad,background:'#00000000'})
    .png({compressionLevel:9}).toFile(join(dir,'icon-'+size+'.png'));
}
