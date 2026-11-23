"""从真实画布与已上传的界面截图，构建 Lookbook 图文教程；不调用生成接口。

输入 manifest: canvas、screenshots（名称到媒体URL）、output；所有媒体沿用真实URL。
输出可交给画布保存API的payload，保留原节点ID与真实生成记录。
"""
from __future__ import annotations
import argparse
import copy
import json
from pathlib import Path


def build(canvas: dict, shots: dict) -> dict:
    v = copy.deepcopy(canvas)
    nodes = [n for n in v['nodes'] if not n['id'].startswith('lbt-')]
    connections = [c for c in v['connections'] if not c['id'].startswith('lbt-')]
    main = next(n for n in nodes if n['type'] == 'lookbook')
    output = next((n for n in nodes if n['type'] == 'output' and n.get('images')), None)
    if not output:
        raise ValueError('必须有真实生成完成的 Output，不能用占位图交付教程')
    refs = [n for n in nodes if n['id'].startswith('lb-tutorial-ref-')]
    original_group = next(n for n in nodes if n['type'] == 'group')
    original_texts = [n for n in nodes if n['type'] == 'text']
    section_items: list[str] = []

    def text(key, content, x, y, w=1000, size=25, bold=False, color='#332d28'):
        n = {'id': 'lbt-' + key, 'type': 'text', 'x': x, 'y': y, 'w': w,
             'text': content, 'textStyle': {'font': 'sans-serif', 'size': size,
             'weight': 700 if bold else 400, 'align': 'left', 'lineHeight': 1.55,
             'color': color, 'opacity': 100, 'background': False, 'padding': 4}}
        nodes.append(n); section_items.append(n['id']); return n

    def image(key, url, name, x, y, w=950, h=540):
        if not url: return None
        n = {'id': 'lbt-' + key, 'type': 'image', 'url': url, 'name': name,
             'x': x, 'y': y, 'w': w, 'h': h, 'mediaKind': 'image',
             'preserveOutputThumbnailSize': True}
        nodes.append(n); section_items.append(n['id']); return n

    def chapter(number, title, x, y, h=1450, w=1700):
        nonlocal section_items
        section_items = []
        g = {'id': f'lbt-group-{number}', 'type': 'group', 'title': f'{number}  {title}',
             'x': x, 'y': y, 'w': w, 'h': h, 'items': section_items}
        nodes.append(g)
        text(f'{number}-eyebrow', f'LOOKBOOK / {number}', x+55, y+70, w-110, 20, True, '#9b6434')
        text(f'{number}-title', title, x+55, y+112, w-110, 46, True)
        return x+55, y+210

    # 顶部是可继续真实操作的完整链路；下方各章是操作说明与实际界面截图。
    original_group.update(x=0, y=0, w=5260, h=1500, title='01  从真实素材到真实九宫格', items=[])
    section_items = original_group['items']
    for n in original_texts:
        section_items.append(n['id'])
    original_texts[0].update(x=70, y=80, w=1800, text='LOOKBOOK  节点操作教程')
    original_texts[0]['textStyle'].update(size=66, weight=700, color='#332d28')
    original_texts[1].update(x=75, y=190, w=2600, text='向光而行 / 秋日牛仔故事     素材 → 角色连线 → 故事 → 生成 → Output')
    original_texts[1]['textStyle'].update(size=30, color='#9b6434')
    original_texts[2].update(x=75, y=1370, w=5000, text='阅读顺序：下方 02—04 设置故事、风格和版式 → 05—07 生成与取图 → 08—10 进阶端口、排错与复用。按 F 总览，再缩放到章节阅读。')
    original_texts[2]['textStyle'].update(size=27, color='#332d28')
    positions = [(80,360),(450,360),(80,860),(450,860)]
    order = ['person','product','material','pose']
    for role,(x,y) in zip(order,positions):
        n = next(n for n in refs if n['id'].endswith(role))
        portrait = n.get('natural_h',1) > n.get('natural_w',1)
        n.update(x=x,y=y,w=320,h=420 if portrait else 280,preserveOutputThumbnailSize=True)
        section_items.append(n['id'])
    text('ref-heading','① 上传四张参考 / 端口决定每张图的用途',80,280,760,26,True)
    text('material-note','整身看身份与衣着；细节看水洗与五金。\n四张均为可双击查看的真实图片节点。',80,1190,710,24)
    main.update(x=1070,y=335,w=520,lookbookGenerationExpanded=True)
    section_items.append(main['id'])
    text('main-heading','② 真实 Lookbook 节点 / 可直接编辑、再次生成',1000,280,1100,26,True)
    text('link-instruction','连线操作：从图片右侧输出圆点拖出，\n松开在 Lookbook 左侧对应人物 / 商品 / 材质 / 姿态端口。\n本例四根曲线都是实际生效的角色连线。',1700,380,650,27)
    text('live-settings','本例视觉设置\n时尚广告 · 九宫格 · 子图 3:4\n2K · HIGH · 颗粒 0.045\n大胆创作：开　保真质检：开\n联网研究：关\n\n生成记录保留在原节点与 Output 内。\n先查看原始需求，再决定是否再次付费生成。',1700,640,650,28)
    output.update(x=2590,y=340,w=1010)
    section_items.append(output['id'])
    text('output-heading','③ 自动回填的真实 Output',2590,280,1200,26,True)
    hero = output['images'][0]
    hero_url = hero if isinstance(hero,str) else (hero.get('url') or hero.get('image') or '')
    image('cover-hero',hero_url,'本次生成实图｜双击查看原图',3790,340,990,990)
    text('hero-caption','成品可双击放大。这里展示实际生成文件，\n不是用素材缩略图拼出来的示意结果。',3790,1350,1300,24)

    x,y=chapter('02','把需求写清楚，让故事真的发生',0,1600)
    text('02-copy','操作：点击原节点「故事 / 广告需求」输入框，写人物、衣着、场景、行动与交付要求。\n也可留空：AI 先综合参考图，规划以服装为主的情境与立意。',x,y,1580,27)
    brief = main.get('lookbookStoryInput') or main.get('lookbookPrompt','')
    prompt = {'id':'lbt-brief-copy','type':'prompt','x':x,'y':y+160,'w':850,'h':760,'text':brief}
    nodes.append(prompt);section_items.append(prompt['id'])
    text('02-structure','本例需求的四层结构\n\n人物与商品：同一人、同一套穿搭。\n场景与光：石墙、百叶窗，固定阳光。\n事件链：赴约 → 调整 → 回头 → 离开。\n镜头：远景 / 动作 / 人像 / 材质交替。\n\n数量与版式分开写：\n「交付1张成品，3行3列，每格3:4。」\n在末尾再次明确「最终仅生成1张成品」。\n避免“不能九张同站姿”等带数量的反句。\n\n左侧是真实提示词节点，便于复制原始需求；\nLookbook 没有单独的文字输入端口，\n请把文字粘贴进原节点需求框。',x+920,y+170,630,25)
    text('02-state','生成后：需求框可能自动回填 AI 整理的故事；「查看原始需求」可追溯输入，「恢复原始需求」可回到最初文字。修改关键输入会使旧规划失效。',x,y+1030,1560,25)

    x,y=chapter('03','选择风格：决定摄影方法',1780,1600)
    image('03-shot',shots.get('style'),'真实操作截图｜选择风格',x,y,1580,900)
    text('03-copy','点击「选择风格」→ 在卡片上点「使用此风格」→ 原节点封面与名称更新。\n本例用「时尚广告」；其余内置项包含奶油青蓝胶片、环境自适应纪实、均衡电影、高调亮色与黑白纪实。\n上传封面只更换卡片封面；「生成封面」会调用图片平台。GitHub Skill 地址 →「安装 Skill」可扩展预设；自定义项可管理或删除。',x,y+940,1570,25)

    x,y=chapter('04','九宫格：先确定版式，再数成品',3560,1600)
    image('04-shot',shots.get('layout'),'真实操作截图｜3行3列与窄间距',x,y,1580,890)
    text('04-copy','点击「拼图版式」→「九宫格」→ 行3、列3、窄间距 →「应用版式」。\n支持自动识别、独立成片、单排三张、单列三张、四宫格、九宫格，以及自定义行列；每边1—5，总格数最多20。间距有无 / 窄 / 标准 / 宽。\n子图比例继承生成参数；非等行列时，整体画幅按 API 支持的近似比例。成品数量控制输出文件数，3×3 控制每个文件里的画面数。',x,y+930,1570,25)

    x,y=chapter('05','展开生成参数，控制成本与质感',0,3150)
    parameter_node=copy.deepcopy(main)
    parameter_node.update(id='lbt-parameter-demo',x=x,y=y,w=520,running=False,runError='',runStatus='',generatedOutputs=[],ecomTaskId='',lookbookPrompt='参数演示节点：本章只展示设置。回到顶部原节点执行生成。最终仅生成1张成品。',lookbookStory=None,lookbookStoryInput='',lookbookPlan='',lookbookContextSignature='',lookbookShotCards=[],lookbookAgentStage='参数演示 · 未执行生成',count=1)
    nodes.append(parameter_node);section_items.append(parameter_node['id'])
    text('05-copy','点击「生成参数」展开 / 收起。\n\n平台 → 先选有可用额度的图片平台。\n模型 → 再选该平台实际支持的模型。\n本例：shiying / gemini-3-pro-image-preview。\n\n画幅：单格的长宽比；本例3:4。\n分辨率：1K / 2K / 4K；本例2K。\n质量：AUTO / MEDIUM / HIGH；本例HIGH。\n成品数量：1—20；九宫格单张应设1。\n文字中的明确数量可能覆盖控件，请避免冲突。\n\n颗粒：0—0.200；本例0.045，克制胶片质感。\n大胆创作：允许自主设计机位与摄影，用户要求优先。\n保真质检：检查时尚表现与商品一致性，会增加等待。\n历史版本若出现“弱图修复”开关，本例关闭；\n新版已移除该能力，不作为本教程必做步骤。',x+630,y+10,920,26)
    text('05-note','本例参数已经填入顶部真实节点。此处额外放置一个可操作的参数演示节点，修改它不会改变已生成的成品。',x,y+1060,1560,25)

    x,y=chapter('06','点击生成，看懂每个阶段的状态',1780,3150)
    image('06-shot',shots.get('running'),'真实过程截图｜故事规划与Output等待槽',x,y,1580,890)
    text('06-copy','点击「生成 Lookbook」一次 → Output 出现等待槽 → 综合参考、构思故事 → 分镜与提示词 → 图片生成 → 可选质检 → 成图回填。\n节点底部显示当前阶段；等待槽计时不是完成凭证，只有真实图片出现才算出图。按钮恢复可点击，也不代表后台旧任务已经结束，勿连续点击重复提交。\n联网研究是可选增强：勾选后研究杂志与品牌案例，界面提示最多30秒，优先执行已选风格；本例关闭，输入素材直接参与规划。',x,y+930,1570,25)

    x,y=chapter('07','查看成品：原图、提示词和后续创作',3560,3150)
    image('07-shot',shots.get('result') or hero_url,'真实结果｜查看本次九宫格',x,y,930,990)
    text('07-copy','在顶部真实 Output 中操作\n\n双击缩略图：打开原图预览。\n选中成品：查看生成信息与提示词。\n下载 / 保存：取得真实成品文件。\n\n需要单格继续创作：\n选中图片 → 九宫格切图 / 网格切图，\n核对3×3后再拆分；切图不是重新生成。\n输出端口可接下游图片节点或视频节点；\n输入前先确认使用整张拼图还是单格。\n\n验收按左上到右下看：\n人脸、发色与服装是否一致；\n远中近景是否有节奏；\n裤型、腰带与牛仔水洗是否走样；\n是否有重复人物、缺格或无关文字。',x+1010,y+10,550,26)

    x,y=chapter('08','七个输入端口：只让参考负责一件事',0,4700,h=1900,w=3480)
    role_rows=[('人物','锁定模特身份、面部与体型；不等于固定原图光线。'),('商品','锁定服装、配饰、包装与版型；整套穿搭也能作为商品参考。'),('场景','限定空间、背景、建筑与环境线索；不应复制图中的陌生人。'),('材质','补足面料、纹理、工艺、五金与细节，避免误作完整构图。'),('Logo','提供品牌字标或规范；在文字中明确是否需要露出、位置与大小。'),('姿态','限定动作、身体方向或机位；不能把姿态图的人换进身份图。'),('版式','提供广告构图、留白与视觉层级；规则网格同时用拼图版式设置。')]
    for i,(name,desc) in enumerate(role_rows):
        text('08-row-'+str(i),f'{i+1:02d}  {name}     {desc}',x,y+i*100,1850,29,i==0)
    text('08-operations','连线与素材操作\n\n点击底部「上传」或把图片拖入画布 → 得到真实图片节点。\n一张图片对应一个角色；同一角色可接多图，合计最多14张。\n按用途拖到对应的左侧端口，不要全部塞进“商品”。\n\n本例实际接入：人物、商品、材质、姿态。\n场景由文字和参考中的共同街巷约束；Logo不露出；\n规则九宫格由版式选择器确定，三项没有硬塞无关图片。\n\n右侧素材是本例真实文件，双击即可查看。\n素材 URL 与引用会随工程包一起携带，跨机不依赖临时目录。',x+1950,y,1370,28)
    person=next(n for n in refs if n['id'].endswith('person'))
    image('08-reference',person['url'],'真实人物参考｜双击查看',x+1960,y+700,460,500)
    text('08-links','真实素材链接（软件内需登录原账号）\n人物：/assets/input/ai_ref_c8af08060fb1.png\n商品：/assets/input/ai_ref_7833fb1d44b7.png\n材质：/assets/input/ai_ref_7877585c860b.png\n姿态：/assets/input/ai_ref_8c15f69e9e43.png\n\n已在顶部使用这些真实URL建立图片节点。',x,y+790,1840,27)

    x,y=chapter('09','失败与重做：先判断阶段，再改输入',3560,4700,h=1900)
    text('09-copy','① 还没有出图，但在计时\n查看底部阶段与日志，区分故事规划和图片生成。\n不要因为按钮变回“生成”就重复点击。\n\n② 上游繁忙 / 503\n本次首轮确实遇到上游繁忙，未产生成功图。\n等待恢复后再提交；保留素材、连线与需求。\n必要时在软件设置检查 AI 助手或图片平台服务。\n\n③ 数量突然变多\n文本里“九张”之类表达会覆盖数量控件。\n把格数写在版式，把最终成品数量放在需求末尾。\n例如：最终仅生成1张成品。\n\n④ 人物、衣服或景别漂移\n检查端口是否接错，商品是否给了清晰正面和细节，\n文字是否同时要求“保留”和“换款”。\n用明确的“保留 / 改变”要求重做。\n\n⑤ 想换风格 / 换商品\n复制顶部工作链，替换对应角色素材或预设，\n恢复并修改原始需求，再生成新的独立版本。\n修改输入后应重新规划，不把旧故事当成新结果。\n\n本教程保留真实结果与生成过程，\n失败截图和成功图片各自标注，不用占位图冒充成品。',x,y,1570,29)

    x,y=chapter('10','一页速查 / 下次按这个顺序做',0,6700,h=750,w=5260)
    text('10-checklist','上传人物与商品 → 连到正确端口 → 填故事与保留项 → 选择风格 → 选择版式 → 核对比例 / 分辨率 / 质量 / 成品数量 → 点生成一次 → 等真实 Output → 放大检查 → 下载或接下游',x,y,5100,34,True)
    text('10-note','最小可用：人物图 + 一句话需求。更精确：加商品、场景、材质、姿态等有职责的参考。九宫格单张：版式3×3，成品1，需求末尾明确“最终仅生成1张成品”。\n工程包用于迁移画布及媒体；再次生成仍需要自己的平台配置与额度。截图是操作记录，顶部的图片、Lookbook 和 Output 是可继续使用的真实节点。',x,y+180,5080,31)
    v['nodes']=nodes;v['connections']=connections
    v['viewport']={'x':40,'y':40,'scale':0.25}
    v['settings']={**v.get('settings',{}),'lookbookTutorialVersion':'2026-10-15-v1'}
    return v


def main():
    p=argparse.ArgumentParser();p.add_argument('manifest',type=Path);a=p.parse_args()
    m=json.loads(a.manifest.read_text(encoding='utf-8-sig'))
    raw=json.loads(Path(m['canvas']).read_text(encoding='utf-8-sig'))
    v=build(raw.get('canvas',raw),m.get('screenshots',{}))
    out=Path(m['output']);out.parent.mkdir(parents=True,exist_ok=True)
    out.write_text(json.dumps(v,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({'output':str(out),'nodes':len(v['nodes']),'connections':len(v['connections'])},ensure_ascii=False))

if __name__=='__main__':main()
