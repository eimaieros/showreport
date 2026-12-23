import { createRoot } from 'react-dom/client';
import { App } from '../src/App.tsx';
import '../src/style.css';
import { LENGTH, pretendFeed } from './pretend.ts';

const intro = (
  <div className="intro">
    <p>
      A lighting desk tells the lamps what to do forty times a second, over an ordinary network. When some of that gets
      lost a light does something strange, and the next day nobody can say why. This recorder can.
    </p>
    <p>
      The evening below is pretend and goes wrong on purpose. The recorder is real, and runs in your browser.{' '}
      <a href="https://github.com/eimaieros/showreport">How it works</a>
    </p>
  </div>
);

createRoot(document.getElementById('root')!).render(<App feed={pretendFeed()} intro={intro} length={LENGTH} />);
