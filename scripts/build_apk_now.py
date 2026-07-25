import subprocess, sys
r = subprocess.run([r'D:\Working\Claw\radio-pwa\android\gradlew.bat', 'assembleRelease'],
    cwd=r'D:\Working\Claw\radio-pwa\android',
    shell=True)
sys.exit(r.returncode)
