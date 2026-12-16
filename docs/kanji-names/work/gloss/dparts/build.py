import json,sys,re,importlib.util
sys.stdout.reconfigure(encoding="utf-8")
D=sys.argv[1]
def load(n):
    s=importlib.util.spec_from_file_location(n,D+"/dparts/"+n+".py");m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m
K={}
for n in ["k1","k2","k3","k4","k5"]: K.update(load(n).K)
C=load("c").C; f=load("fix")
out={"components":{k:{"story":v} for k,v in C.items()},"kanji":{}}
for k,(m,h,r,rd) in K.items():
    if k in f.M: m=f.M[k]
    if k in f.R: r,rd=f.R[k]
    out["kanji"][k]={"meaning":m,"hint":h,"r":r,"reading":rd}
json.dump(out,open(D+"/stories-d.json","w",encoding="utf-8"),ensure_ascii=False,indent=1)
