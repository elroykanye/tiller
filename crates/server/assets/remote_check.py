"""Send a verification plan and digest to an operator-selected SSH runner."""
import json
import os
import shlex
import subprocess
import sys

host, remote, projector, local, *sandbox = sys.argv[1:]
digest = subprocess.run(["/usr/bin/python3", "-I", "-S", "-c", projector, local, "--tiller-fingerprint"],
                        stdout=subprocess.PIPE, timeout=60, check=True).stdout.decode().strip()
receiver = """import json,os,sys
source,path,args,digest=json.load(sys.stdin)
os.environ['TILLER_EXPECT_TREE']=digest
os.execv('/usr/bin/python3',['python3','-I','-S','-c',source,path,*args])
"""
ssh = ["/usr/bin/ssh","-T","-oBatchMode=yes","-oStrictHostKeyChecking=yes","-oConnectTimeout=8",
       "-oClearAllForwardings=yes","-oForwardAgent=no","-oForwardX11=no","--",host,
       shlex.join(["/usr/bin/python3","-I","-S","-c",receiver])]
result = subprocess.run(ssh,input=json.dumps([projector,remote,sandbox,digest]).encode(), timeout=210)
sys.exit(result.returncode if result.returncode>=0 else 128-result.returncode)
