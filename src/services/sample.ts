import type { ParsedCourse } from './course-importer';
import type { UnitDocument } from '../shared/contracts';

export function sampleCourse(): ParsedCourse {
  const unit: UnitDocument = {
    id:'quadratic',title:'이차함수',
    concepts:[{id:'vertex',name:'이차함수',summary:'y = a(x − p)² + q의 꼭짓점은 (p, q)예요.',
      explanation:'제곱항이 0이 되는 x에서 함수값이 극값을 가집니다.',example:'y = (x − 2)² + 3의 꼭짓점은 (2, 3)이에요.',
      finalNote:'괄호 안 부호가 바뀐다는 점을 기억하세요.'}],
    questions:[
      {id:'card-1',mode:'flashcard',conceptIds:['vertex'],prompt:'y = (x − 2)² + 3\n꼭짓점은 어디일까요?',accepted:['(2, 3)','(2,3)'],explanation:'y = (x − p)² + q에서 꼭짓점은 (p, q)예요.'},
      {id:'card-2',mode:'flashcard',conceptIds:['vertex'],prompt:'y = x² − 4x + 7의\n대칭축은?',accepted:['x = 2','x=2'],explanation:'x² − 4x를 완전제곱식으로 바꾸면 (x − 2)²가 돼요.'},
      {id:'card-3',mode:'flashcard',conceptIds:['vertex'],prompt:'y = −2(x + 1)² + 5의\n최댓값은?',accepted:['5'],explanation:'계수가 음수이면 그래프가 아래로 열려요.'},
      {id:'quiz-1',mode:'mcq',conceptIds:['vertex'],prompt:'y = (x − 2)² + 3의 꼭짓점은?',correctId:'b',
        choices:[{id:'a',text:'(−2, 3)',reason:'괄호 안이 0이 되는 x는 2예요.'},{id:'b',text:'(2, 3)',reason:'x = 2를 대입하면 y = 3이에요.'},
          {id:'c',text:'(3, 2)',reason:'x와 y 좌표를 바꿔 썼어요.'},{id:'d',text:'(2, −3)',reason:'상수항은 +3이에요.'}],
        explanation:'y = (x − p)² + q에서 꼭짓점은 (p, q)예요.'},
      {id:'cloze-1',mode:'cloze',prompt:'y = (x − 4)² + 2의 대칭축은 x = ___이에요.',accepted:['4']},
      {id:'ox-1',mode:'ox',prompt:'이차항의 계수가 음수이면 그래프가 위로 열려요.',correct:false,corrected:'이차항의 계수가 음수이면 그래프가 아래로 열려요.'},
      {id:'numeric-1',mode:'numeric',prompt:'y = −(x − 1)² + 6의 최댓값을 구하세요.',numeric:{answer:6,tolerance:0}},
      {id:'matching-1',mode:'matching',prompt:'식의 성질을 연결하세요.',pairs:[{left:'a > 0',right:'위로 열림'},{left:'a < 0',right:'아래로 열림'}]},
      {id:'ordering-1',mode:'ordering',prompt:'완전제곱식으로 바꾸는 순서를 배열하세요.',correctSteps:['x항의 계수를 확인한다','그 계수의 절반을 제곱한다','더하고 뺀 항을 정리한다']},
      {id:'recall-1',mode:'recall',prompt:'꼭짓점과 대칭축의 관계를 설명하세요.',modelAnswer:'포물선의 대칭축은 꼭짓점을 지나는 수직선이에요.',points:2,rubric:[{label:'꼭짓점을 지나감',points:1},{label:'수직선임',points:1}]},
      {id:'compare-1',mode:'compare',prompt:'이차항 계수의 부호에 따른 차이를 비교하세요.',targets:['a > 0','a < 0'],rows:[{criterion:'열리는 방향',cells:['위','아래']},{criterion:'꼭짓점의 함수값',cells:['최솟값','최댓값']}]},
      {id:'worked-1',mode:'worked',prompt:'y = x² − 4x + 7의 꼭짓점을 구하세요.',steps:[{action:'x² − 4x에 4를 더하고 뺍니다.',reason:'(x − 2)²을 만들어요.'},{action:'y = (x − 2)² + 3으로 정리합니다.',reason:'괄호가 0인 곳의 함수값을 읽어요.'}],finalAnswer:'(2, 3)'}
    ]
  };
  return {
    manifest:{datasetId:'brain-blast-example-quadratic',revision:1,subject:{name:'수학',field:'수학',language:'ko'},
      unitFiles:[{id:unit.id,path:'units/quadratic.json'}],
      modePlan:{flashcard:{status:'primary'},mcq:{status:'primary'},summary:{status:'primary'},image:{status:'off'}},
      mocks:[{id:'practice',title:'이차함수 연습 시험',questionIds:['quiz-1','ox-1','numeric-1'],durationSeconds:180,reveal:'after_submit'}]},
    units:[{id:unit.id,title:unit.title,conceptCount:unit.concepts!.length,questionCount:unit.questions!.length}],
    unitDocuments:[unit],assets:[],assetCount:0,warnings:[]
  };
}
