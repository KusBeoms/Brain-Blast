# macOS 자동 업데이트

기억폭탄은 GitHub Releases의 정식 버전을 사용합니다. 배포용 앱은 시작 10초 뒤와 실행 중 6시간마다 새 버전을 확인하고, 발견하면 백그라운드에서 다운로드합니다. **설정 → 앱 업데이트**에서 자동 확인을 끄거나 직접 확인할 수 있습니다. **재시작해 설치**를 선택할 때 앱이 업데이트됩니다. 학습과 로컬 데이터 기능은 인터넷 없이 사용할 수 있습니다.

## 첫 배포 설정

GitHub Actions의 릴리스 워크플로는 실행 중인 공개 저장소를 업데이트 출처로 사용합니다. 로컬에서 `npm run package:github`를 실행하면 GitHub의 `origin`을 사용합니다. 별도의 공개 배포 저장소를 쓸 경우 로컬 빌드에 `BRAIN_BLAST_GITHUB_REPOSITORY=소유자/저장소`를 지정할 수 있습니다.

공개 저장소의 **Settings → Secrets and variables → Actions**에 아래 비밀을 등록합니다.

| 비밀 이름 | 값 |
| --- | --- |
| `MAC_CSC_LINK` | Developer ID Application 인증서와 개인 키가 담긴 Base64 `.p12` |
| `MAC_CSC_KEY_PASSWORD` | `.p12` 암호 |
| `APPLE_ID` | Apple ID 이메일 |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple ID 앱 전용 암호 |
| `APPLE_TEAM_ID` | Apple Developer 팀 ID |

Apple의 코드 서명은 macOS 자동 업데이트에 필요합니다. 서명 및 공증을 마친 앱은 후속 버전에도 같은 Developer ID로 서명하세요. 기존 로컬 설치본을 사용하는 경우 GitHub Releases에 처음 게시한 서명된 DMG를 설치하면 이후 앱 안에서 업데이트할 수 있습니다. [electron-builder 자동 업데이트 문서](https://www.electron.build/v26/docs/features/auto-update/) · [macOS 공증 문서](https://www.electron.build/v26/docs/notarization/)

## 버전 게시

1. `package.json`과 `package-lock.json`의 버전이 준비된 커밋을 GitHub에 푸시합니다.
2. 해당 커밋에 패키지 버전과 같은 `v` 태그를 만들고 푸시합니다. 0.1.2라면 `v0.1.2`입니다.
3. GitHub Actions가 테스트, Apple Silicon 패키징, Developer ID 서명과 공증 검사를 마친 뒤 같은 태그로 GitHub Release를 게시합니다. 릴리스에는 DMG, 자동 업데이트용 ZIP, 블록 맵과 `latest-mac.yml`이 포함됩니다.

로컬 설치 확인에는 `npm run package:mac`을 사용하세요. 이 명령으로 만든 설치본은 업데이트 확인이 비활성화됩니다.
