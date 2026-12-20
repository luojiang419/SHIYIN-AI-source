"""使用 Adobe ZXPSignCmd 签名并生成当前用户级安装器。"""
from pathlib import Path
import os, shutil, subprocess, tempfile, zipfile, secrets
HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
OUT = ROOT / "本地资料" / "Photoshop插件"
OUT.mkdir(parents=True,exist_ok=True)
signer = os.environ.get("ZXP_SIGN_CMD","ZXPSignCmd")
def sign(*args):
    if subprocess.run([signer,*args],cwd=temp).returncode:
        raise SystemExit("Adobe 签名工具执行失败")
with tempfile.TemporaryDirectory() as temp:
    temp=Path(temp)
    src=shutil.copytree(HERE/"extension",temp/"extension")
    # 同画布共享像素拆分实现，避免旧版 CEP 加载其他浏览器界面依赖。
    code=(ROOT/"static/atlas/split.js").read_text(encoding="utf8")
    algo=code[code.index("  function separate("):code.index("  function draw(")]
    (src/"separate.js").write_text("function layer(img,title,x,y){return {img,title,x:x==null?img.width/2:x,y:y==null?img.height/2:y};}\n"+algo,encoding="utf8")
    cert=os.environ.get("ZXP_CERT")
    if cert:
        password=os.environ["ZXP_PASSWORD"]
    else:
        cert=temp/"local.p12"
        password=secrets.token_hex(20)
        sign("-selfSignedCert","CN","Shanghai","SHIYING","SHIYING Works",password,cert,"-validityDays","3650")
    zxp=temp/"works.zxp"
    sign("-sign",src,zxp,cert,password)
    sign("-verify",zxp)
    with zipfile.ZipFile(zxp) as package:
        package.extractall(temp/"signed")
    sign("-verify",temp/"signed")
    subprocess.run(["ISCC","/Qp","/DSigned="+str(temp/"signed"),"/O"+str(OUT),str(HERE/"setup.iss")],check=True)
    shutil.copyfile(zxp,OUT/"SHIYING-Photoshop-Works-1.0.2.zxp")
