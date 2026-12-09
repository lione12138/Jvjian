'use strict';
const $=id=>document.getElementById(id);
$('page-count').innerHTML=jujianPageCount.options;
$('typography').innerHTML=jujianTypography.markup+jujianAppearance.textColorMarkup;
$('appearance').innerHTML=jujianAppearance.markup;
$('discussion').innerHTML=jujianDiscussion.markup;
$('floating-settings').innerHTML=jujianFloatingSettings.markup;
$('feedback').innerHTML=jujianFeedback.markup;
jujianFeedback.connect(document);
let discussion=jujianDiscussion.defaults;
const refreshDiscussion=jujianDiscussion.connect(document,async changes=>{
  await chrome.storage.local.set(changes);
  discussion=jujianDiscussion.normalize({...discussion,...changes});
  refreshDiscussion(discussion);
  $('status').textContent='书友想法设置已保存。';
});
let appearance=jujianAppearance.defaults;
const refreshAppearance=jujianAppearance.connect(document,async changes=>{
  await chrome.storage.local.set(changes);
  appearance=jujianAppearance.normalize({...appearance,...changes});
  refreshAppearance(appearance);
});
let floating=jujianFloatingSettings.defaults;
const refreshFloating=jujianFloatingSettings.connect(document,async changes=>{
  $('floating-visibility').disabled=true;
  try{
    await chrome.storage.local.set(changes);
    floating=jujianFloatingSettings.normalize({...floating,...changes});
    $('status').textContent=changes.floatingHidden===true?'已隐藏悬浮按钮。可在此处重新显示。':'悬浮按钮设置已保存。';
  }catch{
    $('status').textContent='悬浮按钮设置保存失败，请重试。';
  }
  refreshFloating(floating);
  $('floating-visibility').disabled=false;
});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area!=='local')return;
  const keys=Object.keys(changes).filter(key=>Object.hasOwn(jujianFloatingSettings.defaults,key));
  if(!keys.length)return;
  floating=jujianFloatingSettings.normalize({
    ...floating,...Object.fromEntries(keys.map(key=>[key,changes[key].newValue])),
  });
  refreshFloating(floating);
});
async function init(){
  const values=await chrome.storage.local.get({singlePageEnabled:true,...jujianPageWidth.defaults,...jujianPageCount.defaults,...jujianTypography.defaults,...jujianAppearance.defaults,...jujianDiscussion.defaults,...jujianFloatingSettings.defaults});
  $('enabled').checked=values.singlePageEnabled!==false;
  $('page-count').value=String(jujianPageCount.fromSettings(values));
  jujianPageWidth.updateSelect($('page-width'),jujianPageWidth.fromSettings(values));
  appearance=jujianAppearance.normalize(values);
  refreshAppearance(appearance);
  discussion=jujianDiscussion.normalize(values);
  refreshDiscussion(discussion);
  floating=jujianFloatingSettings.normalize(values);
  refreshFloating(floating);
  $('floating-visibility').disabled=false;
  for(const control of jujianTypography.controls){
    $(control.key).value=jujianTypography.valueFor(control,values[control.key]);
  }
}
$('enabled').addEventListener('change',async()=>{
  await chrome.storage.local.set({singlePageEnabled:$('enabled').checked});
  $('status').textContent='已应用到打开的阅读页。';
});
$('page-count').addEventListener('change',async()=>{
  await chrome.storage.local.set({longPageCount:Number($('page-count').value)});
  $('status').textContent='页长设置已保存。';
});
$('page-width').addEventListener('change',async()=>{
  await chrome.storage.local.set(jujianPageWidth.changes($('page-width').value));
  $('status').textContent='页面宽度已保存。';
});
for(const control of jujianTypography.controls){
  const {key}=control;
  $(key).addEventListener('change',async()=>{
    await chrome.storage.local.set({[key]:jujianTypography.valueFor(control,$(key).value)});
    $('status').textContent='正文排版已保存。';
  });
}
init().catch(()=>{$('status').textContent='设置读取失败，请重新打开弹窗。';});
